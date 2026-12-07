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

	"github.com/jaab-tech/fluxrig/pkg/sdk"
	"github.com/stretchr/testify/require"
)

func TestManifest(t *testing.T) {
	g := New()
	m := g.Manifest()
	require.Equal(t, "sim_load", m.Type)
	require.Equal(t, sdk.CategoryLogic, m.Category)
	require.Len(t, m.Ports, 1)
	require.Equal(t, "out", m.Ports[0].Name)
	require.Equal(t, sdk.PortOut, m.Ports[0].Dir)
	require.NotEmpty(t, m.ConfigSchema)
}

func TestNewGearIsNotRunning(t *testing.T) {
	g := New()
	require.NotNil(t, g)
	require.False(t, g.started.Load())
}

// The factory builds the gear through New, and Stop is safe even on a gear
// that was never built that way.
func TestStopIsSafeOnAGearBuiltWithoutNew(t *testing.T) {
	require.NoError(t, (&Gear{}).Stop())
	require.NoError(t, New().Stop())
}
