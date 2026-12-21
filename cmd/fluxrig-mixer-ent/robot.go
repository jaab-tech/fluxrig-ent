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
	"fmt"
	"os"

	"github.com/jaab-tech/fluxrig/pkg/mixer/api"

	"github.com/jaab-tech/fluxrig-ent/pkg/robotmixer"
)

// The Mixer reaches the Robot runners on the bus: it starts and stops their
// runs, keeps their reports and records each run in the audit trail. Its
// options come from the environment, and an option that is not valid stops
// the Mixer before it starts.
func init() {
	opts, err := robotmixer.OptionsFromEnv()
	if err == nil {
		var ext api.Extension
		if ext, err = robotmixer.Extension(opts); err == nil {
			api.RegisterExtension("robot", ext)
			return
		}
	}
	fmt.Fprintln(os.Stderr, "fluxrig-mixer-ent:", err)
	os.Exit(2)
}
