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

import (
	"testing"
	"time"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/stretchr/testify/require"
)

func TestResponseCodeIsReadFromFieldThirtyNine(t *testing.T) {
	resp := fluxmsg.New()
	require.NoError(t, resp.Set("iso8583.field.39", "05"))
	require.Equal(t, "05", responseCode(resp))

	require.Equal(t, "", responseCode(fluxmsg.New()), "an answer with no code counts without one")
}

// Service time is measured from the io gear's receipt time. A request with no
// receipt time has no service time to report.
func TestServiceTimeIsMeasuredFromReceipt(t *testing.T) {
	req := fluxmsg.New()
	req.TSInit = time.Now().Add(-5 * time.Millisecond).UnixNano()
	d := serviceTime(req)
	require.GreaterOrEqual(t, d, 5*time.Millisecond)

	require.Equal(t, time.Duration(0), serviceTime(fluxmsg.New()))
}
