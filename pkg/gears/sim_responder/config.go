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

package sim_responder

import "time"

// Config holds the configuration for the sim_responder gear.
//
// The responder is a pure logic gear: requests arrive decoded on the "in"
// port (io gear → codec gear) and fields-only responses leave on "out"
// (codec gear → io gear). There is no listen address — transport is the io
// gear's job.
type Config struct {
	// Spec is the spec reference (store URN or file path).
	Spec string `json:"spec" yaml:"spec"`

	// Trigger controls when the responder processes requests.
	// Values: "on_load" (default, process immediately),
	// "on_control" (drop requests until sim.start arrives).
	Trigger string `json:"trigger" yaml:"trigger"`

	// Delay is the base latency to simulate scheme processing time.
	Delay string `json:"delay" yaml:"delay"`

	// DelayJitter varies the delay of each response: the gear adds a uniform
	// random offset between -DelayJitter and +DelayJitter, and a result below
	// zero waits no time. Empty (the default) keeps the delay fixed.
	DelayJitter string `json:"delay_jitter" yaml:"delay_jitter"`

	// Concurrency is how many responses can wait for their delay at the same
	// time. Each waits on its own. When all are waiting, the next request
	// waits for a free one. Zero takes DefaultConcurrency; 1 answers one
	// request at a time, in order.
	Concurrency int `json:"concurrency" yaml:"concurrency"`

	// Timezone is the clock that $NOW and $RRN render: "local" (the zone of the
	// machine, the default), "GMT" or "UTC", or the name of a zone such as
	// "America/Montevideo".
	Timezone string `json:"timezone" yaml:"timezone"`

	// Seed makes $AUTH/$RAND/$ENUM and the delay jitter reproducible across
	// runs and across a sim.reset, for the same requests in the same order,
	// the same way sim_source.Config.Seed does. Zero (the
	// default) keeps the responder's prior behavior: seeded from the wall
	// clock, so replies vary run to run. Set it when a test or a demo needs
	// the exact same replies for the exact same requests.
	Seed int64 `json:"seed" yaml:"seed"`

	// DeterministicClock makes $NOW and $RRN use a fixed instant derived
	// from Seed instead of the wall clock. False (the default) keeps the
	// prior behavior: output timestamps track when the gear actually ran.
	DeterministicClock bool `json:"deterministic_clock" yaml:"deterministic_clock"`

	// Default response field values, applied over the spec's responder defaults:
	// a key set here wins over the same key in the spec. A responder with no
	// default in either place answers with only the fields its rules set.
	// Keys can be field numbers ("39") or aliases ("resp_code").
	Default map[string]string `json:"default" yaml:"default"`

	// Rules define conditional response logic: the first whose condition holds
	// on the request sets its fields over the defaults. A configuration that
	// writes no rules uses the spec's responder rules. One that writes rules,
	// even an empty list, uses those instead, as a whole.
	Rules []ResponderRule `json:"rules" yaml:"rules"`

	// RulesWritten says the configuration wrote `rules`, so an empty list
	// means no rules rather than the spec's.
	RulesWritten bool `json:"-" yaml:"-"`
}

// ResponderRule defines a conditional response rule.
type ResponderRule struct {
	// Name identifies the rule for logging.
	Name string `json:"name" yaml:"name"`

	// When is a when-expression evaluated against the request message.
	When string `json:"when" yaml:"when"`

	// Set defines response field overrides when the rule matches.
	// Keys can be field numbers or aliases.
	Set map[string]string `json:"set" yaml:"set"`

	// Delay overrides the base delay for this rule.
	Delay string `json:"delay,omitempty" yaml:"delay,omitempty"`
}

// DefaultConcurrency is how many responses wait at the same time when the
// configuration does not say.
const DefaultConcurrency = 64

// DefaultConfig returns a Config with sensible defaults.
func DefaultConfig() Config {
	return Config{
		Trigger:     "on_load",
		Delay:       "50ms",
		Concurrency: DefaultConcurrency,
	}
}

// ParseDelay parses a delay string into a time.Duration.
func ParseDelay(s string) (time.Duration, error) {
	if s == "" {
		return 0, nil
	}
	return time.ParseDuration(s)
}
