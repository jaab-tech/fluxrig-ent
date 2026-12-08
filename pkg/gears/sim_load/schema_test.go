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

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/gears"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

// The run-level warmup and report are not applied. The Mixer refuses them at
// import, with the check every gear's config goes through, instead of taking
// a key that changes nothing.
func TestTheRunRefusesKeysItDoesNotApply(t *testing.T) {
	f := gears.NewFactory()
	f.Register("sim_load", func() sdk.NativeGear { return New() })
	base := func() map[string]any {
		return map[string]any{
			"run_id":  "run-1",
			"targets": []any{map[string]any{"name": "s", "gear_name": "scheme", "rack": "r1", "kind": "source"}},
		}
	}
	require.NoError(t, f.ValidateConfig("sim_load", base()))
	for _, key := range []string{"warmup", "report"} {
		cfg := base()
		cfg[key] = "5s"
		err := f.ValidateConfig("sim_load", cfg)
		require.Error(t, err, key)
		require.Contains(t, err.Error(), key)
	}
}
