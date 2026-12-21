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

package robot

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// Handle answers one request. Nothing in it waits for git or make: a start
// is admitted or refused at once, and the run goes on its own.
func (r *Runner) Handle(ctx context.Context, data []byte) Reply {
	var req Request
	if err := json.Unmarshal(data, &req); err != nil {
		return Reply{Code: wire.CodeBadRequest, Error: "the request is not valid JSON"}
	}
	switch req.Op {
	case wire.OpCatalog:
		return Reply{Code: wire.CodeOK, Suites: r.Offered(ctx)}
	case wire.OpRuns:
		return Reply{Code: wire.CodeOK, Runs: r.Runs()}
	case wire.OpEnded:
		return Reply{Code: wire.CodeOK, Ended: r.Ended()}
	case wire.OpStart:
		info, err := r.Start(ctx, req.Suite, req.Commit)
		if err != nil {
			return refusal(err)
		}
		return Reply{Code: wire.CodeOK, Run: &info, Subject: wire.EventsSubject(r.name, info.ID)}
	case wire.OpStop:
		if err := r.Stop(req.Run); err != nil {
			return refusal(err)
		}
		return Reply{Code: wire.CodeOK}
	default:
		return Reply{Code: wire.CodeBadRequest, Error: "op must be catalog, runs, ended, start or stop"}
	}
}

func refusal(err error) Reply {
	code := wire.CodeBadRequest
	switch {
	case errors.Is(err, ErrUnknownSuite):
		code = wire.CodeUnknownSuite
	case errors.Is(err, ErrBusy):
		code = wire.CodeBusy
	case errors.Is(err, ErrNoToxiproxy):
		code = wire.CodeNoToxiproxy
	case errors.Is(err, ErrUnknownRun):
		code = wire.CodeUnknownRun
	}
	return Reply{Code: code, Error: err.Error()}
}
