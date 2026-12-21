// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1
//
// This file is part of fluxrig Enterprise Gears.
// Licensed under the Business Source License 1.1 (BSL-1.1).
// See https://mariadb.com/bsl11/ for the full license text.
//
// Additional Use Grant: none. Production use requires a commercial licence.
// Change Date: Four years after release.
// Change License: Apache-2.0.

package robot

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// Refusals of a start. Studio shows the message.
var (
	ErrUnknownSuite = errors.New("the suite is not in the catalog")
	ErrBusy         = errors.New("the runner is busy")
	ErrNoToxiproxy  = errors.New("the chaos suites need the Toxiproxy server, and the runner does not find it")
	ErrUnknownRun   = errors.New("no such run")
)

// Publisher sends one event on core NATS.
type Publisher func(subject string, data []byte) error

// Filer keeps one report of a run, of the given kind (output, log, report),
// and returns the SHA-256 that names it.
type Filer func(ctx context.Context, kind, path string) (string, error)

type run struct {
	RunInfo
	repo     Repo
	suite    Suite
	dir      string
	cancel   context.CancelFunc
	stopping string // the outcome a stop or a timeout set
	cmd      *exec.Cmd
	done     chan struct{}
	others   map[string]string // runs that overlapped this one: id to suite
}

// Runner runs the suites of its catalog.
type Runner struct {
	name string
	cat  *Catalog
	log  *slog.Logger
	git  git

	pubMu sync.RWMutex
	pub   Publisher // nil between sessions: events are dropped then
	filer Filer     // nil between sessions: reports are not filed then

	// toxiproxy reports whether the Toxiproxy server is there. Tests replace it.
	toxiproxy func(ctx context.Context) bool

	mu      sync.Mutex
	runs    map[string]*run
	offsets []int // free port offsets
	wg      sync.WaitGroup

	// ended keeps the run.end event of each run for endedKeep, oldest
	// first. The event goes on core NATS, and a Mixer that was not there
	// when it went reads it here. now is the clock; tests replace it.
	endedMu   sync.Mutex
	ended     []endedRun
	endedKeep time.Duration
	now       func() time.Time
}

// endedRun is one kept run.end event.
type endedRun struct {
	at    time.Time
	event json.RawMessage
}

// NewRunner builds a runner named name, the node's name on the bus. Its runs
// outlive a session: SetPublisher gives it the bus of each new one.
func NewRunner(name string, cat *Catalog, pub Publisher, log *slog.Logger) *Runner {
	r := &Runner{
		name:      name,
		cat:       cat,
		pub:       pub,
		log:       log,
		git:       git{timeout: duration(cat.Settings.GitTimeout)},
		now:       time.Now,
		endedKeep: duration(cat.Settings.EndedKeep),
		runs:      map[string]*run{},
		offsets:   append([]int(nil), cat.Settings.PortOffsets...),
	}
	r.toxiproxy = r.toxiproxyFound
	return r
}

// SetPublisher sets where events go, or nil while there is no bus.
func (r *Runner) SetPublisher(p Publisher) {
	r.pubMu.Lock()
	r.pub = p
	r.pubMu.Unlock()
}

// SetFiler sets where reports go, or nil while there is no bus.
func (r *Runner) SetFiler(f Filer) {
	r.pubMu.Lock()
	r.filer = f
	r.pubMu.Unlock()
}

// fileReports files the result files a run named and returns their hashes
// by kind. A report that cannot be filed is named in the errors.
func (r *Runner) fileReports(files map[string]string) (map[string]string, []string) {
	r.pubMu.RLock()
	filer := r.filer
	r.pubMu.RUnlock()
	hashes := map[string]string{}
	if len(files) == 0 {
		return hashes, nil
	}
	if filer == nil {
		return hashes, []string{"no bus: the reports stay on the runner"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), duration(r.cat.Settings.FileTimeout))
	defer cancel()
	var errs []string
	kinds := make([]string, 0, len(files))
	for k := range files {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	for _, kind := range kinds {
		hash, err := filer(ctx, kind, files[kind])
		if err != nil {
			errs = append(errs, kind+": "+err.Error())
			continue
		}
		hashes[kind] = hash
	}
	return hashes, errs
}

// toxiproxyFound looks for the Toxiproxy server the chaos suites start.
func (r *Runner) toxiproxyFound(context.Context) bool {
	_, err := exec.LookPath(r.cat.Settings.Toxiproxy)
	return err == nil
}

// Offered is the catalog as the runner offers it now: no chaos suite without
// the Toxiproxy server.
func (r *Runner) Offered(ctx context.Context) []Suite {
	toxi := r.toxiproxy(ctx)
	out := make([]Suite, 0, len(r.cat.Suites))
	for _, s := range r.cat.Suites {
		if s.Class == ClassChaos && !toxi {
			continue
		}
		out = append(out, s)
	}
	return out
}

// Runs lists the runs that are going.
func (r *Runner) Runs() []RunInfo {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]RunInfo, 0, len(r.runs))
	for _, x := range r.runs {
		out = append(out, x.RunInfo)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Started.Before(out[j].Started) })
	return out
}

// Start starts suite at commit and returns at once. Whether the commit is on
// the trunk is known after a fetch, so a commit off the trunk ends the run
// with the outcome refused, in its events.
func (r *Runner) Start(ctx context.Context, suiteName, commit string) (RunInfo, error) {
	s, ok := r.cat.Suite(suiteName)
	if !ok {
		return RunInfo{}, fmt.Errorf("%w: %s", ErrUnknownSuite, suiteName)
	}
	if !commitHash.MatchString(commit) {
		return RunInfo{}, fmt.Errorf("commit %q is not a hex hash of 7 to 40 characters", commit)
	}
	if s.Class == ClassChaos && !r.toxiproxy(ctx) {
		return RunInfo{}, ErrNoToxiproxy
	}

	r.mu.Lock()
	if err := r.admit(s); err != nil {
		r.mu.Unlock()
		return RunInfo{}, err
	}
	id := uuid.NewString()
	x := &run{
		RunInfo: RunInfo{ID: id, Suite: s.Name, Class: s.Class, Commit: commit, Offset: r.offsets[0], Started: time.Now().UTC()},
		repo:    r.cat.Repos[s.Repo],
		suite:   s,
		dir:     filepath.Join(r.cat.Settings.WorkDir, id),
		done:    make(chan struct{}),
		others:  map[string]string{},
	}
	r.offsets = r.offsets[1:]
	for _, o := range r.runs {
		o.others[id] = s.Name
		x.others[o.ID] = o.Suite
	}
	runCtx, cancel := context.WithTimeout(context.Background(), r.cat.RunTimeout(s))
	x.cancel = cancel
	r.runs[id] = x
	info := x.RunInfo
	r.wg.Add(1)
	r.mu.Unlock()

	go r.execute(runCtx, x)
	return info, nil
}

// admit refuses a suite that cannot run now. The caller holds mu.
func (r *Runner) admit(s Suite) error {
	if s.Class.Exclusive() && len(r.runs) > 0 {
		return fmt.Errorf("%w: a %s suite runs alone, and %d run(s) are going", ErrBusy, s.Class, len(r.runs))
	}
	for _, o := range r.runs {
		if o.Class.Exclusive() {
			return fmt.Errorf("%w: %s (%s) runs alone", ErrBusy, o.Suite, o.Class)
		}
	}
	if len(r.offsets) == 0 {
		return fmt.Errorf("%w: every port offset is in use", ErrBusy)
	}
	return nil
}

// Stop ends a run: the suite's process group gets SIGTERM, so its teardown
// runs, and SIGKILL after settings.stop_timeout.
func (r *Runner) Stop(id string) error {
	r.mu.Lock()
	x, ok := r.runs[id]
	if ok && x.stopping == "" {
		x.stopping = wire.OutcomeStopped
	}
	r.mu.Unlock()
	if !ok {
		return fmt.Errorf("%w: %s", ErrUnknownRun, id)
	}
	x.cancel()
	return nil
}

// Close stops every run and waits for them.
func (r *Runner) Close() {
	r.mu.Lock()
	for _, x := range r.runs {
		if x.stopping == "" {
			x.stopping = wire.OutcomeStopped
		}
		x.cancel()
	}
	r.mu.Unlock()
	r.wg.Wait()
}

func (r *Runner) execute(ctx context.Context, x *run) {
	defer r.wg.Done()
	end := map[string]any{"suite": x.Suite, "class": x.Class, "commit": x.Commit, "port_offset": x.Offset}
	host, _ := os.Hostname()
	end["host"] = host
	end["load_start"] = loadAverage()

	outcome, err := r.perform(ctx, x, end)
	if err != nil {
		end["error"] = err.Error()
		r.log.Warn("Robot run ended", "run", x.ID, "suite", x.Suite, "outcome", outcome, "error", err)
	}

	r.mu.Lock()
	delete(r.runs, x.ID)
	r.offsets = append(r.offsets, x.Offset)
	others := make([]map[string]string, 0, len(x.others))
	for id, suite := range x.others {
		others = append(others, map[string]string{"run": id, "suite": suite})
	}
	r.mu.Unlock()
	x.cancel()

	end["outcome"] = outcome
	end["others"] = others
	end["load_end"] = loadAverage()
	end["elapsed_ms"] = time.Since(x.Started).Milliseconds()
	r.emit(x, wire.EventEnd, end)
	close(x.done)
}

// perform does the run and returns its outcome.
func (r *Runner) perform(ctx context.Context, x *run, end map[string]any) (string, error) {
	r.emit(x, wire.EventPrepare, map[string]any{"suite": x.Suite, "commit": x.Commit})
	if err := os.MkdirAll(x.dir, 0o750); err != nil {
		return wire.OutcomeError, err
	}
	if err := r.git.prepare(ctx, x.repo); err != nil {
		return r.stopped(x, wire.OutcomeError), err
	}
	full, err := r.git.onTrunk(ctx, x.repo, x.Commit)
	if errors.Is(err, ErrNotOnTrunk) {
		return wire.OutcomeRefused, err
	}
	if err != nil {
		return r.stopped(x, wire.OutcomeError), err
	}
	r.mu.Lock()
	x.Commit = full
	r.mu.Unlock()
	end["commit"] = full

	tree := filepath.Join(x.dir, "tree")
	if err := r.git.checkout(ctx, x.repo, tree, full); err != nil {
		return r.stopped(x, wire.OutcomeError), err
	}
	defer func() {
		// The worktree goes. The events, the make log and the Robot results
		// (under the run root that run.sh prints) stay.
		rctx, cancel := context.WithTimeout(context.Background(), r.git.timeout)
		defer cancel()
		if err := r.git.release(rctx, x.repo, tree); err != nil {
			r.log.Warn("Cannot remove the worktree of a run", "run", x.ID, "error", err)
		}
	}()

	events := filepath.Join(x.dir, "events.jsonl")
	logPath := filepath.Join(x.dir, "make.log")
	logFile, err := os.Create(logPath)
	if err != nil {
		return wire.OutcomeError, err
	}
	defer logFile.Close()

	cmd := exec.Command("make", "-C", tree, x.suite.Target)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	cmd.Env = append(os.Environ(),
		"FLUXRIG_TEST_PORT_OFFSET="+strconv.Itoa(x.Offset),
		"FLUXRIG_ROBOT_EVENTS="+events,
	)
	for k, v := range x.suite.Env {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	ownGroup(cmd)
	r.emit(x, wire.EventStart, map[string]any{"suite": x.Suite, "commit": full, "target": x.suite.Target, "port_offset": x.Offset})
	if err := cmd.Start(); err != nil {
		return wire.OutcomeError, err
	}

	tail := newTail(events, duration(r.cat.Settings.EventsPollInterval), func(line map[string]any) {
		r.emit(x, "", line)
	})
	tailDone := make(chan struct{})
	tailCtx, stopTail := context.WithCancel(context.Background())
	go func() { tail.follow(tailCtx); close(tailDone) }()

	waited := make(chan error, 1)
	go func() { waited <- cmd.Wait() }()
	var runErr error
	select {
	case runErr = <-waited:
	case <-ctx.Done():
		r.mu.Lock()
		if x.stopping == "" {
			x.stopping = wire.OutcomeTimeout
		}
		r.mu.Unlock()
		signalGroup(cmd, false)
		timer := time.NewTimer(duration(r.cat.Settings.StopTimeout))
		select {
		case runErr = <-waited:
		case <-timer.C:
			signalGroup(cmd, true)
			runErr = <-waited
		}
		timer.Stop()
	}
	stopTail()
	<-tailDone

	end["exit_code"] = cmd.ProcessState.ExitCode()
	end["binaries"] = hashBinaries(filepath.Join(tree, "bin"))
	files := tail.files()
	end["files"] = files
	reports, fileErrs := r.fileReports(files)
	end["reports"] = reports
	if len(fileErrs) > 0 {
		end["reports_error"] = strings.Join(fileErrs, "; ")
	}
	if s := r.stopped(x, ""); s != "" {
		return s, nil
	}
	if runErr != nil {
		return wire.OutcomeFailed, nil
	}
	return wire.OutcomePassed, nil
}

// stopped is the outcome a stop or a timeout set, or fallback.
func (r *Runner) stopped(x *run, fallback string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if x.stopping != "" {
		return x.stopping
	}
	return fallback
}

// emit publishes one event of a run. A line from the Robot listener keeps
// its own fields, and gets the run and the runner.
func (r *Runner) emit(x *run, event string, fields map[string]any) {
	msg := make(map[string]any, len(fields)+4)
	for k, v := range fields {
		msg[k] = v
	}
	if event != "" {
		msg["event"] = event
		msg["at"] = r.now().UTC().Format(time.RFC3339Nano)
	}
	msg["runner"] = r.name
	msg["run"] = x.ID
	data, err := json.Marshal(msg)
	if err != nil {
		r.log.Warn("Cannot encode a run event", "run", x.ID, "error", err)
		return
	}
	if event == wire.EventEnd {
		r.keepEnded(data)
	}
	r.pubMu.RLock()
	pub := r.pub
	r.pubMu.RUnlock()
	if pub == nil {
		r.log.Debug("No bus: a run event is dropped", "run", x.ID)
		return
	}
	if err := pub(wire.EventsSubject(r.name, x.ID), data); err != nil {
		r.log.Warn("Cannot publish a run event", "run", x.ID, "error", err)
	}
}

// hashBinaries is the SHA-256 of each file make left in dir.
func hashBinaries(dir string) map[string]string {
	out := map[string]string{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return out
	}
	for _, e := range entries {
		if !e.Type().IsRegular() {
			continue
		}
		f, err := os.Open(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		h := sha256.New()
		_, err = io.Copy(h, f)
		_ = f.Close()
		if err == nil {
			out[e.Name()] = hex.EncodeToString(h.Sum(nil))
		}
	}
	return out
}

// loadAverage is the host's load average when the system has one, so a load
// figure is never read without what else ran.
func loadAverage() string {
	raw, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return ""
	}
	fields := strings.Fields(string(raw))
	if len(fields) < 3 {
		return ""
	}
	return strings.Join(fields[:3], " ")
}

// keepEnded keeps one run.end event, and forgets the ones older than
// endedKeep.
func (r *Runner) keepEnded(event []byte) {
	r.endedMu.Lock()
	defer r.endedMu.Unlock()
	r.ended = append(r.pruneEnded(), endedRun{at: r.now(), event: append(json.RawMessage(nil), event...)})
}

// Ended returns the run.end events that the runner keeps, oldest first.
func (r *Runner) Ended() []json.RawMessage {
	r.endedMu.Lock()
	defer r.endedMu.Unlock()
	r.ended = r.pruneEnded()
	out := make([]json.RawMessage, len(r.ended))
	for i, e := range r.ended {
		out[i] = e.event
	}
	return out
}

// pruneEnded drops the kept events older than endedKeep. The caller holds
// endedMu.
func (r *Runner) pruneEnded() []endedRun {
	cut := r.now().Add(-r.endedKeep)
	i := 0
	for i < len(r.ended) && r.ended[i].at.Before(cut) {
		i++
	}
	return r.ended[i:]
}
