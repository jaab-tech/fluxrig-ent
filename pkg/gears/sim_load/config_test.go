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

package sim_load

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestParseConfig(t *testing.T) {
	c, err := ParseConfig(map[string]any{
		"run_id":           "run-1",
		"duration":         "30s",
		"warmup":           "5s",
		"report":           "/tmp/fluxrig/report.json",
		"active_test_case": "tc-1",
		"targets": []any{
			map[string]any{
				"name":      "source-rack1",
				"gear_name": "rack1.source",
				"rack":      "rack-1",
				"kind":      "source",
				"test_case": "tc-1",
				"rate_tps":  100.0,
			},
			map[string]any{
				"name":      "responder-rack1",
				"gear_name": "rack1.responder",
				"rack":      "rack-1",
				"kind":      "responder",
			},
		},
		"test_cases": map[string]any{
			"tc-1": map[string]any{
				"spec":     "iso8583-v87-ascii:v3.1.0",
				"seed":     42,
				"rate_tps": 100.0,
				"mix": []any{
					map[string]any{"use": "0100", "weight": 80},
					map[string]any{"use": "0800", "weight": 20},
				},
				"defaults": map[string]any{"3": "000000"},
				"templates": map[string]any{
					"0100": map[string]any{"2": "4111111111111111"},
				},
			},
		},
	})
	require.NoError(t, err)
	require.Equal(t, "run-1", c.RunID)
	require.Equal(t, 30*time.Second, time.Duration(c.Duration))
	require.Equal(t, 5*time.Second, time.Duration(c.Warmup))
	require.Equal(t, "/tmp/fluxrig/report.json", c.Report)
	require.Equal(t, "tc-1", c.ActiveTestCase)
	require.Len(t, c.Targets, 2)
	require.Equal(t, "source", c.Targets[0].Kind)
	require.Equal(t, "rack1.source", c.Targets[0].GearName)
	require.Equal(t, "rack-1", c.Targets[0].Rack)
	require.Equal(t, "tc-1", c.Targets[0].TestCaseRef)
	require.Equal(t, 100.0, c.Targets[0].RateTPS)
	require.Equal(t, "responder", c.Targets[1].Kind)

	tc := c.TestCases["tc-1"]
	require.Equal(t, "iso8583-v87-ascii:v3.1.0", tc.Spec)
	require.Equal(t, int64(42), tc.Seed)
	require.Equal(t, 100.0, tc.RateTPS)
	require.Len(t, tc.Mix, 2)
	require.Equal(t, "0100", tc.Mix[0].Use)
	require.Equal(t, 80, tc.Mix[0].Weight)
	require.Equal(t, "000000", tc.Defaults["3"])
	require.Equal(t, "4111111111111111", tc.Templates["0100"]["2"])
}

func TestParseConfigMissingRunID(t *testing.T) {
	c, err := ParseConfig(map[string]any{})
	require.NoError(t, err)
	require.Error(t, c.Validate())
	require.Contains(t, c.Validate().Error(), "run_id is required")
}

func TestParseConfigInvalidKind(t *testing.T) {
	c, err := ParseConfig(map[string]any{
		"run_id": "r",
		"targets": []any{
			map[string]any{"gear_name": "g", "kind": "invalid"},
		},
	})
	require.NoError(t, err)
	require.Error(t, c.Validate())
}

func TestParseConfigUndefinedTestCaseRef(t *testing.T) {
	c, err := ParseConfig(map[string]any{
		"run_id": "r",
		"targets": []any{
			map[string]any{"gear_name": "g", "kind": "source", "test_case": "missing"},
		},
	})
	require.NoError(t, err)
	require.Error(t, c.Validate())
}

func TestParseConfigUndefinedActiveTestCase(t *testing.T) {
	c, err := ParseConfig(map[string]any{
		"run_id":           "r",
		"active_test_case": "missing",
	})
	require.NoError(t, err)
	require.Error(t, c.Validate())
}

func TestApplyDefaults(t *testing.T) {
	c := &Config{RunID: "r"}
	c.ApplyDefaults()
	require.Equal(t, time.Duration(0), time.Duration(c.Duration), "zero duration is no limit")
	require.Equal(t, 5*time.Second, time.Duration(c.Warmup))
	require.NotNil(t, c.TestCases)
	require.NotNil(t, c.Targets)
}

func TestTestCaseFor(t *testing.T) {
	c := &Config{
		RunID:          "r",
		ActiveTestCase: "default",
		TestCases:      map[string]TestCase{"default": {Spec: "s"}, "special": {Spec: "x"}},
		Targets:        []Target{{Kind: "source", TestCaseRef: "special"}, {Kind: "source"}},
	}
	require.Equal(t, "x", c.testCaseFor(c.Targets[0]).Spec)
	require.Equal(t, "s", c.testCaseFor(c.Targets[1]).Spec)

	// No active test case and no ref on the target: empty result.
	c2 := &Config{
		RunID:   "r2",
		Targets: []Target{{Kind: "source"}},
	}
	require.Equal(t, TestCase{}, c2.testCaseFor(c2.Targets[0]))
}
