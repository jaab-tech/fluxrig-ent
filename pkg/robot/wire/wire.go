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

// Package wire is what a Robot runner and a Mixer say to each other on the
// bus: the subjects, the control requests and replies, and the run events.
// The runner (package robot) and the Mixer extension (package robotmixer)
// both use it, and neither imports the other.
package wire

import (
	"encoding/json"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
)

// CtrlSubject is where the Mixer asks a runner to list, start and stop runs,
// as a request with a reply, on core NATS.
func CtrlSubject(runner string) string {
	return "flux.robot.ctrl." + fluxmsg.SubjectToken(runner)
}

// EventsSubject is where the events of one run go, on core NATS. It has one
// token more than a control subject, so no runner name makes the two meet.
func EventsSubject(runner, run string) string {
	return "flux.robot.run." + fluxmsg.SubjectToken(runner) + "." + fluxmsg.SubjectToken(run)
}

// EventsOfRunner matches the events of every run of one runner.
func EventsOfRunner(runner string) string {
	return "flux.robot.run." + fluxmsg.SubjectToken(runner) + ".*"
}

// AllEvents matches the events of every run of every runner.
const AllEvents = "flux.robot.run.*.*"

// DefaultReportsBucket is the object store that keeps the reports of the
// runs, each named by the SHA-256 of its content. The Mixer creates it.
const DefaultReportsBucket = "fluxrig_robot_reports"

// Operations of a control request.
const (
	OpCatalog = "catalog"
	OpRuns    = "runs"
	OpStart   = "start"
	OpStop    = "stop"
	// OpEnded lists the run.end events that the runner keeps.
	OpEnded = "ended"
)

// Reply codes.
const (
	CodeOK           = "ok"
	CodeBadRequest   = "bad_request"
	CodeUnknownSuite = "unknown_suite"
	CodeBusy         = "busy"
	CodeNoToxiproxy  = "no_toxiproxy"
	CodeUnknownRun   = "unknown_run"
)

// Class separates the suites the way the make targets do. A load or chaos
// suite runs alone on its runner.
type Class string

const (
	ClassFunctional Class = "functional"
	ClassLoad       Class = "load"
	ClassChaos      Class = "chaos"
)

// Exclusive reports whether a suite of this class runs alone.
func (c Class) Exclusive() bool { return c == ClassLoad || c == ClassChaos }

// Suite is one entry a runner offers. There are no free arguments: a run
// names a suite and a commit, and the suite says what runs.
type Suite struct {
	Name   string `yaml:"name" json:"name"`
	Repo   string `yaml:"repo" json:"repo"`
	Target string `yaml:"target" json:"target"`
	Class  Class  `yaml:"class" json:"class"`
	// Expected is how long the suite usually takes, for Studio.
	Expected string `yaml:"expected" json:"expected,omitempty"`
	// Timeout ends a run that takes longer. Empty is the runner's run_timeout.
	Timeout string `yaml:"timeout" json:"timeout,omitempty"`
	// Env is added to the environment of make, for a suite that needs
	// another checkout (FLUXRIG_DIR for the suites of fluxrig-ent). It stays
	// on the runner.
	Env map[string]string `yaml:"env" json:"-"`
}

// RunInfo describes a run that is going.
type RunInfo struct {
	ID      string    `json:"id"`
	Suite   string    `json:"suite"`
	Class   Class     `json:"class"`
	Commit  string    `json:"commit"`
	Offset  int       `json:"port_offset"`
	Started time.Time `json:"started"`
}

// Request is one control request. A start names a suite of the catalog and a
// commit, nothing else.
type Request struct {
	Op     string `json:"op"`
	Suite  string `json:"suite,omitempty"`
	Commit string `json:"commit,omitempty"`
	Run    string `json:"run,omitempty"`
}

// Reply answers a request.
type Reply struct {
	Code   string    `json:"code"`
	Error  string    `json:"error,omitempty"`
	Suites []Suite   `json:"suites,omitempty"`
	Runs   []RunInfo `json:"runs,omitempty"`
	Run    *RunInfo  `json:"run,omitempty"`
	// Subject is where the events of a started run go.
	Subject string `json:"subject,omitempty"`
	// Ended are the run.end events that the runner keeps, as it published
	// them, oldest first.
	Ended []json.RawMessage `json:"ended,omitempty"`
}

// Events of a run, besides the lines of the Robot listener.
const (
	EventPrepare = "run.prepare"
	EventStart   = "run.start"
	EventEnd     = "run.end"
)

// Outcomes of a run, in its run.end event.
const (
	OutcomePassed  = "passed"
	OutcomeFailed  = "failed"
	OutcomeRefused = "refused"
	OutcomeStopped = "stopped"
	OutcomeTimeout = "timeout"
	OutcomeError   = "error"
)
