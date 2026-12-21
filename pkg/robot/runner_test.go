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
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// The Makefile of the throwaway origin: each target stands for a suite.
// "pass" writes two listener lines and a binary, "fail" exits 1, "hold"
// waits for a file and runs its teardown on SIGTERM.
const fakeMakefile = `
pass:
	@mkdir -p bin && echo built > bin/fake
	@echo '{"v":1,"seq":1,"event":"test.start","name":"One"}' >> "$$FLUXRIG_ROBOT_EVENTS"
	@echo '{"v":1,"seq":2,"event":"test.end","name":"One","status":"PASS","offset":"'$$FLUXRIG_TEST_PORT_OFFSET'"}' >> "$$FLUXRIG_ROBOT_EVENTS"
	@echo '{"v":1,"seq":3,"event":"file","kind":"log","path":"/tmp/x/log.html"}' >> "$$FLUXRIG_ROBOT_EVENTS"

fail:
	@exit 1

hold:
	@trap 'echo teardown > "$$HOLD_DIR/teardown"; exit 143' TERM; touch "$$HOLD_DIR/started"; while :; do sleep 0.05; done
`

func gitIn(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.org", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.org")
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, "git %v: %s", args, out)
	return strings.TrimSpace(string(out))
}

// origin makes a repository with a trunk commit and a branch commit.
func origin(t *testing.T) (dir, trunk, branch string) {
	t.Helper()
	dir = t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "main")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "Makefile"), []byte(fakeMakefile), 0o644))
	gitIn(t, dir, "add", "Makefile")
	gitIn(t, dir, "commit", "-q", "-m", "trunk")
	trunk = gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "checkout", "-q", "-b", "side")
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "side")
	branch = gitIn(t, dir, "rev-parse", "HEAD")
	gitIn(t, dir, "checkout", "-q", "main")
	return dir, trunk, branch
}

type sink struct {
	mu   sync.Mutex
	msgs []map[string]any
}

func (s *sink) publish(_ string, data []byte) error {
	var m map[string]any
	if err := json.Unmarshal(data, &m); err != nil {
		return err
	}
	s.mu.Lock()
	s.msgs = append(s.msgs, m)
	s.mu.Unlock()
	return nil
}

// end waits for the run.end of run and returns it with the events before it.
func (s *sink) end(t *testing.T, run string) (map[string]any, []map[string]any) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		s.mu.Lock()
		var mine []map[string]any
		for _, m := range s.msgs {
			if m["run"] == run {
				mine = append(mine, m)
			}
		}
		s.mu.Unlock()
		if n := len(mine); n > 0 && mine[n-1]["event"] == "run.end" {
			return mine[n-1], mine
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("no run.end for %s", run)
	return nil, nil
}

func testRunner(t *testing.T, offsets ...int) (*Runner, *sink, string, string) {
	t.Helper()
	dir, trunk, branch := origin(t)
	if len(offsets) == 0 {
		offsets = []int{2000, 3000}
	}
	cat := &Catalog{
		Settings: Settings{WorkDir: t.TempDir(), PortOffsets: offsets, StopTimeout: "10s", EventsPollInterval: "20ms"},
		Repos:    map[string]Repo{"r": {URL: dir, Trunk: "main", Dir: filepath.Join(t.TempDir(), "clone")}},
		Suites: []Suite{
			{Name: "pass", Repo: "r", Target: "pass", Class: ClassFunctional},
			{Name: "fail", Repo: "r", Target: "fail", Class: ClassFunctional},
			{Name: "hold", Repo: "r", Target: "hold", Class: ClassFunctional},
			{Name: "hold-load", Repo: "r", Target: "hold", Class: ClassLoad},
			{Name: "chaos", Repo: "r", Target: "pass", Class: ClassChaos},
		},
	}
	cat.applyDefaults()
	require.NoError(t, cat.check())
	s := &sink{}
	r := NewRunner("runner-a", cat, s.publish, slog.New(slog.NewTextHandler(io.Discard, nil)))
	r.toxiproxy = func(context.Context) bool { return false }
	t.Cleanup(r.Close)
	return r, s, trunk, branch
}

func TestRunner_PassesAndForwardsTheListener(t *testing.T) {
	r, s, trunk, _ := testRunner(t)
	info, err := r.Start(context.Background(), "pass", trunk[:12])
	require.NoError(t, err)
	assert.Equal(t, 2000, info.Offset)

	end, all := s.end(t, info.ID)
	assert.Equal(t, wire.OutcomePassed, end["outcome"])
	assert.Equal(t, trunk, end["commit"], "the run records the full hash")
	assert.EqualValues(t, 0, end["exit_code"])
	assert.Contains(t, end["binaries"], "fake")
	assert.Equal(t, map[string]any{"log": "/tmp/x/log.html"}, end["files"])

	var kinds []string
	for _, m := range all {
		kinds = append(kinds, m["event"].(string))
		assert.Equal(t, "runner-a", m["runner"])
	}
	assert.Equal(t, []string{"run.prepare", "run.start", "test.start", "test.end", "file", "run.end"}, kinds)
	assert.Equal(t, "2000", all[3]["offset"], "make gets the port offset")
	assert.Empty(t, r.Runs(), "the run is gone")
}

func TestRunner_Fails(t *testing.T) {
	r, s, trunk, _ := testRunner(t)
	info, err := r.Start(context.Background(), "fail", trunk)
	require.NoError(t, err)
	end, _ := s.end(t, info.ID)
	assert.Equal(t, wire.OutcomeFailed, end["outcome"])
	assert.EqualValues(t, 2, end["exit_code"], "make reports a failed target with 2")
}

func TestRunner_RefusesACommitOffTheTrunk(t *testing.T) {
	r, s, _, branch := testRunner(t)
	info, err := r.Start(context.Background(), "pass", branch)
	require.NoError(t, err, "the trunk check needs a fetch, so it ends the run")
	end, all := s.end(t, info.ID)
	assert.Equal(t, wire.OutcomeRefused, end["outcome"])
	assert.Contains(t, end["error"], "not on main")
	for _, m := range all {
		assert.NotEqual(t, "run.start", m["event"], "nothing ran")
	}
}

func TestRunner_RefusesBadInput(t *testing.T) {
	r, _, trunk, _ := testRunner(t)
	_, err := r.Start(context.Background(), "nope", trunk)
	assert.ErrorIs(t, err, ErrUnknownSuite)
	_, err = r.Start(context.Background(), "pass", "main")
	assert.Error(t, err, "a branch name is not a commit")
	_, err = r.Start(context.Background(), "pass", "--upload-pack=x")
	assert.Error(t, err)
	_, err = r.Start(context.Background(), "chaos", trunk)
	assert.ErrorIs(t, err, ErrNoToxiproxy)
	for _, s := range r.Offered(context.Background()) {
		assert.NotEqual(t, ClassChaos, s.Class, "no chaos suite without the Toxiproxy")
	}
}

// startHold starts a hold suite and waits until make runs it.
func startHold(t *testing.T, r *Runner, suite, commit string) RunInfo {
	t.Helper()
	hold := t.TempDir()
	r.cat.Suites[indexOf(r.cat, suite)].Env = map[string]string{"HOLD_DIR": hold}
	info, err := r.Start(context.Background(), suite, commit)
	require.NoError(t, err)
	deadline := time.Now().Add(30 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(hold, "started")); err == nil {
			return info
		}
		require.True(t, time.Now().Before(deadline), "the hold suite did not start")
		time.Sleep(20 * time.Millisecond)
	}
}

func indexOf(c *Catalog, name string) int {
	for i, s := range c.Suites {
		if s.Name == name {
			return i
		}
	}
	return -1
}

func TestRunner_StopRunsTheTeardown(t *testing.T) {
	r, s, trunk, _ := testRunner(t)
	info := startHold(t, r, "hold", trunk)
	hold := r.cat.Suites[indexOf(r.cat, "hold")].Env["HOLD_DIR"]

	require.NoError(t, r.Stop(info.ID))
	end, _ := s.end(t, info.ID)
	assert.Equal(t, wire.OutcomeStopped, end["outcome"])
	_, err := os.Stat(filepath.Join(hold, "teardown"))
	assert.NoError(t, err, "SIGTERM reached the suite, so its teardown ran")
	assert.ErrorIs(t, r.Stop(info.ID), ErrUnknownRun)
}

func TestRunner_LoadRunsAlone(t *testing.T) {
	r, s, trunk, _ := testRunner(t)
	load := startHold(t, r, "hold-load", trunk)

	_, err := r.Start(context.Background(), "pass", trunk)
	assert.ErrorIs(t, err, ErrBusy, "nothing starts beside a load suite")
	require.NoError(t, r.Stop(load.ID))
	s.end(t, load.ID)

	fn := startHold(t, r, "hold", trunk)
	_, err = r.Start(context.Background(), "hold-load", trunk)
	assert.ErrorIs(t, err, ErrBusy, "a load suite does not start beside another run")
	second, err := r.Start(context.Background(), "pass", trunk)
	require.NoError(t, err, "two functional suites run at once")
	assert.NotEqual(t, fn.Offset, second.Offset)
	end, _ := s.end(t, second.ID)
	assert.Equal(t, []any{map[string]any{"run": fn.ID, "suite": "hold"}}, end["others"], "the record names what else ran")
	require.NoError(t, r.Stop(fn.ID))
	s.end(t, fn.ID)
}

func TestRunner_OffsetsCapTheRuns(t *testing.T) {
	r, s, trunk, _ := testRunner(t, 2000)
	first := startHold(t, r, "hold", trunk)
	_, err := r.Start(context.Background(), "pass", trunk)
	assert.ErrorIs(t, err, ErrBusy)
	require.NoError(t, r.Stop(first.ID))
	s.end(t, first.ID)
	_, err = r.Start(context.Background(), "pass", trunk)
	assert.NoError(t, err, "the offset is free again")
}

func TestHandle(t *testing.T) {
	r, _, trunk, _ := testRunner(t)
	ctx := context.Background()
	assert.Equal(t, wire.CodeBadRequest, r.Handle(ctx, []byte("{")).Code)
	assert.Equal(t, wire.CodeBadRequest, r.Handle(ctx, []byte(`{"op":"exec"}`)).Code)
	assert.Equal(t, wire.CodeUnknownSuite, r.Handle(ctx, []byte(`{"op":"start","suite":"x","commit":"abcdef1"}`)).Code)
	assert.Equal(t, wire.CodeNoToxiproxy, r.Handle(ctx, []byte(`{"op":"start","suite":"chaos","commit":"`+trunk+`"}`)).Code)
	assert.Equal(t, wire.CodeUnknownRun, r.Handle(ctx, []byte(`{"op":"stop","run":"x"}`)).Code)
	cat := r.Handle(ctx, []byte(`{"op":"catalog"}`))
	assert.Equal(t, wire.CodeOK, cat.Code)
	assert.Len(t, cat.Suites, 4)

	started := r.Handle(ctx, []byte(`{"op":"start","suite":"pass","commit":"`+trunk+`"}`))
	require.Equal(t, wire.CodeOK, started.Code, started.Error)
	assert.Equal(t, "flux.robot.run.runner-a."+started.Run.ID, started.Subject)
}

// The end of a run goes on core NATS, and a Mixer that was not there loses
// it. The runner keeps it for ended_keep, also when it had no bus.
func TestRunner_KeepsTheEnds(t *testing.T) {
	r, s, trunk, _ := testRunner(t)
	ctx := context.Background()
	first, err := r.Start(ctx, "pass", trunk)
	require.NoError(t, err)
	s.end(t, first.ID)

	r.SetPublisher(nil)
	second, err := r.Start(ctx, "fail", trunk)
	require.NoError(t, err)
	require.Eventually(t, func() bool { return len(r.Ended()) == 2 }, 30*time.Second, 20*time.Millisecond, "the end of a run with no bus is kept too")

	reply := r.Handle(ctx, []byte(`{"op":"ended"}`))
	require.Equal(t, wire.CodeOK, reply.Code, reply.Error)
	require.Len(t, reply.Ended, 2)
	var ends []map[string]any
	for _, raw := range reply.Ended {
		var m map[string]any
		require.NoError(t, json.Unmarshal(raw, &m))
		ends = append(ends, m)
	}
	assert.Equal(t, first.ID, ends[0]["run"], "oldest first")
	assert.Equal(t, second.ID, ends[1]["run"])
	assert.Equal(t, wire.EventEnd, ends[1]["event"])
	assert.Equal(t, wire.OutcomeFailed, ends[1]["outcome"])
	assert.NotEmpty(t, ends[1]["at"])

	later := time.Now().Add(duration(DefaultEndedKeep) + time.Minute)
	r.endedMu.Lock()
	r.now = func() time.Time { return later }
	r.endedMu.Unlock()
	assert.Empty(t, r.Ended(), "an end older than ended_keep is forgotten")
}
