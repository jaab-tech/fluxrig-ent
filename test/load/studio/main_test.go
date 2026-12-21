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

package main

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// Every step holds its shares: of the first n browsers, about share*n hold a
// stream, from n = 10 on.
func TestTheSharesHoldAtEveryStep(t *testing.T) {
	for _, n := range []int{10, 20, 50, 100, 1000} {
		below := 0
		for i := 0; i < n; i++ {
			if spread(i) < 0.5 {
				below++
			}
		}
		require.InDelta(t, 0.5*float64(n), float64(below), 1+0.02*float64(n), "n=%d", n)
	}
}

func TestTheOptionsAreChecked(t *testing.T) {
	t.Setenv("FLUXRIG_API_TOKEN", "x")
	_, err := parse([]string{"-steps", "10,5"})
	require.Error(t, err, "steps must rise")
	_, err = parse([]string{"-traffic-share", "0.5"})
	require.Error(t, err, "a traffic share needs the ports")
	_, err = parse([]string{"-traffic", "r:g.out", "-traffic-share", "0.7", "-logs-share", "0.4"})
	require.Error(t, err, "a browser holds one stream at most")
	o, err := parse([]string{"-traffic", "rack-1:a.in,b.out", "-traffic-share", "0.5"})
	require.NoError(t, err)
	require.Equal(t, []string{"a.in", "b.out"}, o.ports)
	_, err = parse([]string{"-traffic", "rack-1:a", "-traffic-share", "0.5"})
	require.Error(t, err, "a port is named as gear.port")

	t.Setenv("FLUXRIG_API_TOKEN", "")
	_, err = parse(nil)
	require.Error(t, err, "the token comes from the environment")
}
