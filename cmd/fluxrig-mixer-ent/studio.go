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
	"github.com/jaab-tech/fluxrig/pkg/mixer/api"

	"github.com/jaab-tech/fluxrig-ent/pkg/studio"
)

// Studio is served by the Mixer itself, from the files embedded in this
// binary: no other process is needed. The operator signs in with the API
// token.
func init() {
	ext, err := studio.Extension(studio.Options{})
	if err != nil {
		// The default options are valid: an error is a broken build.
		panic(err)
	}
	api.RegisterExtension("studio", ext)
}
