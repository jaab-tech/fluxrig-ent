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

// Package robot is the Robot runner: a node of kind robot-runner that runs the
// Robot suites of its catalog at a trunk commit, when the Mixer asks.
package robot

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// Repo is a repository the runner keeps a clone of.
type Repo struct {
	// URL is what the clone fetches from.
	URL string `yaml:"url"`
	// Trunk is the branch a commit must be on.
	Trunk string `yaml:"trunk"`
	// Dir is the runner's clone. Every run checks its commit out in a
	// worktree of its own under the runner's work directory.
	Dir string `yaml:"dir"`
}

// The protocol types, from package wire.
type (
	Class   = wire.Class
	Suite   = wire.Suite
	RunInfo = wire.RunInfo
	Request = wire.Request
	Reply   = wire.Reply
)

// The classes of a suite.
const (
	ClassFunctional = wire.ClassFunctional
	ClassLoad       = wire.ClassLoad
	ClassChaos      = wire.ClassChaos
)

// Settings bound the runner.
type Settings struct {
	// WorkDir holds one directory per run: its worktree, its events and its
	// log.
	WorkDir string `yaml:"work_dir"`
	// PortOffsets are the FLUXRIG_TEST_PORT_OFFSET values of the runs that run
	// at once, one each. Their number caps the runs at once.
	PortOffsets []int `yaml:"port_offsets"`
	// RunTimeout ends a run whose suite sets no timeout.
	RunTimeout string `yaml:"run_timeout"`
	// StopTimeout is how long a stop waits for the suite's teardown before it
	// kills the process group.
	StopTimeout string `yaml:"stop_timeout"`
	// GitTimeout bounds one git command.
	GitTimeout string `yaml:"git_timeout"`
	// Toxiproxy is the Toxiproxy server the chaos suites start themselves,
	// a name on the PATH or a path. Without it, no chaos suite is offered.
	Toxiproxy string `yaml:"toxiproxy"`
	// EventsPollInterval is how often the runner reads new run events.
	EventsPollInterval string `yaml:"events_poll_interval"`
	// ReportsBucket is the object store the runner files the reports of a
	// run in. The Mixer creates it; its name must match the Mixer's.
	ReportsBucket string `yaml:"reports_bucket"`
	// FileTimeout bounds the filing of the reports of one run.
	FileTimeout string `yaml:"file_timeout"`
	// EndedKeep is how long the runner keeps the end of a run for a Mixer
	// that asks. A Mixer that was down, or that had no bus, when a run
	// ended writes its record from it.
	EndedKeep string `yaml:"ended_keep"`
}

// Catalog is the runner's file: what it runs and where.
type Catalog struct {
	Settings Settings        `yaml:"settings"`
	Repos    map[string]Repo `yaml:"repos"`
	Suites   []Suite         `yaml:"suites"`
}

// Defaults of the settings, used when the catalog leaves them empty.
const (
	DefaultRunTimeout         = "2h"
	DefaultStopTimeout        = "60s"
	DefaultGitTimeout         = "5m"
	DefaultToxiproxy          = "toxiproxy-server"
	DefaultEventsPollInterval = "250ms"
	DefaultFileTimeout        = "2m"
	DefaultEndedKeep          = "24h"
)

// DefaultPortOffsets lets two runs go at once, on offsets the engine's
// suites were checked at.
var DefaultPortOffsets = []int{2000, 3000}

var suiteName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
var makeTarget = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)

// LoadCatalog reads and checks the catalog file.
func LoadCatalog(path string) (*Catalog, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read the catalog: %w", err)
	}
	var c Catalog
	if err := yaml.Unmarshal(raw, &c); err != nil {
		return nil, fmt.Errorf("parse the catalog %s: %w", path, err)
	}
	c.applyDefaults()
	if err := c.check(); err != nil {
		return nil, fmt.Errorf("catalog %s: %w", path, err)
	}
	return &c, nil
}

func (c *Catalog) applyDefaults() {
	s := &c.Settings
	if s.RunTimeout == "" {
		s.RunTimeout = DefaultRunTimeout
	}
	if s.StopTimeout == "" {
		s.StopTimeout = DefaultStopTimeout
	}
	if s.GitTimeout == "" {
		s.GitTimeout = DefaultGitTimeout
	}
	if s.Toxiproxy == "" {
		s.Toxiproxy = DefaultToxiproxy
	}
	if s.EventsPollInterval == "" {
		s.EventsPollInterval = DefaultEventsPollInterval
	}
	if s.ReportsBucket == "" {
		s.ReportsBucket = wire.DefaultReportsBucket
	}
	if s.FileTimeout == "" {
		s.FileTimeout = DefaultFileTimeout
	}
	if s.EndedKeep == "" {
		s.EndedKeep = DefaultEndedKeep
	}
	if len(s.PortOffsets) == 0 {
		s.PortOffsets = append([]int(nil), DefaultPortOffsets...)
	}
}

func (c *Catalog) check() error {
	var errs []error
	if c.Settings.WorkDir == "" || !filepath.IsAbs(c.Settings.WorkDir) {
		errs = append(errs, errors.New("settings.work_dir must be an absolute path"))
	}
	for name, d := range map[string]string{
		"run_timeout": c.Settings.RunTimeout, "stop_timeout": c.Settings.StopTimeout,
		"git_timeout": c.Settings.GitTimeout, "file_timeout": c.Settings.FileTimeout,
		"ended_keep":           c.Settings.EndedKeep,
		"events_poll_interval": c.Settings.EventsPollInterval,
	} {
		if v, err := time.ParseDuration(d); err != nil || v <= 0 {
			errs = append(errs, fmt.Errorf("settings.%s %q is not a positive duration", name, d))
		}
	}
	seenOffset := map[int]bool{}
	for _, o := range c.Settings.PortOffsets {
		if o < 0 || seenOffset[o] {
			errs = append(errs, fmt.Errorf("settings.port_offsets: %d is negative or repeated", o))
		}
		seenOffset[o] = true
	}
	for name, r := range c.Repos {
		if r.URL == "" || r.Trunk == "" || r.Dir == "" || !filepath.IsAbs(r.Dir) {
			errs = append(errs, fmt.Errorf("repos.%s needs url, trunk and an absolute dir", name))
		}
	}
	seen := map[string]bool{}
	for i, s := range c.Suites {
		switch {
		case !suiteName.MatchString(s.Name):
			errs = append(errs, fmt.Errorf("suites[%d]: name %q is not lowercase letters, digits, - and _", i, s.Name))
		case seen[s.Name]:
			errs = append(errs, fmt.Errorf("suites[%d]: name %q is repeated", i, s.Name))
		}
		seen[s.Name] = true
		if _, ok := c.Repos[s.Repo]; !ok {
			errs = append(errs, fmt.Errorf("suite %s: repo %q is not in repos", s.Name, s.Repo))
		}
		if !makeTarget.MatchString(s.Target) {
			errs = append(errs, fmt.Errorf("suite %s: target %q is not a make target name", s.Name, s.Target))
		}
		switch s.Class {
		case ClassFunctional, ClassLoad, ClassChaos:
		default:
			errs = append(errs, fmt.Errorf("suite %s: class %q is not functional, load or chaos", s.Name, s.Class))
		}
		for field, d := range map[string]string{"expected": s.Expected, "timeout": s.Timeout} {
			if d == "" {
				continue
			}
			if v, err := time.ParseDuration(d); err != nil || v <= 0 {
				errs = append(errs, fmt.Errorf("suite %s: %s %q is not a positive duration", s.Name, field, d))
			}
		}
	}
	return errors.Join(errs...)
}

// Suite finds a suite by name.
func (c *Catalog) Suite(name string) (Suite, bool) {
	for _, s := range c.Suites {
		if s.Name == name {
			return s, true
		}
	}
	return Suite{}, false
}

// RunTimeout is how long a run of s may take.
func (c *Catalog) RunTimeout(s Suite) time.Duration {
	if s.Timeout != "" {
		d, _ := time.ParseDuration(s.Timeout)
		return d
	}
	d, _ := time.ParseDuration(c.Settings.RunTimeout)
	return d
}

// duration reads a setting that check already parsed.
func duration(v string) time.Duration {
	d, _ := time.ParseDuration(v)
	return d
}
