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

package studio

import (
	"fmt"
	"io/fs"
	"net/http"
	"strings"

	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
)

// Options are the choices of the binary that serves Studio.
type Options struct {
	// SignInURL is where the sign-in screen sends a browser that has no
	// session, instead of asking for the API token: the page of an extension
	// that signs a visitor in, for example. It is a path of the Mixer's own
	// origin, such as "/showcase/auth/sign-in". Empty keeps the token form.
	SignInURL string
	// GuideURL is a page of the binary that explains what to look at, such as
	// the start page of a demo. Studio links to it from its header, so a
	// visitor finds it again after leaving it. It is a path of the Mixer's own
	// origin. Empty shows no link.
	GuideURL string
	// GuideLabel is the text of that link. Empty is "Guide".
	GuideLabel string
	// ReadersSeeClear lets a read session receive the records of a clear tap
	// in the traffic view. Off by default: a writer may open a clear tap, and
	// a reader of the same gear then gets no records from it. A binary that
	// shows synthetic data to readers on purpose sets it.
	ReadersSeeClear bool
	// Web is a build of Studio to serve instead of the one embedded here: a
	// binary that builds Studio's source with its own plug-ins (see
	// studio/src/plugins) passes its build. It needs an index.html at its
	// root. Nil serves the embedded build.
	Web fs.FS
}

func (o Options) validate() error {
	if o.SignInURL != "" && !ownPath(o.SignInURL) {
		return fmt.Errorf("studio: the sign-in URL %q is not a path of the Mixer's origin, such as /auth/sign-in", o.SignInURL)
	}
	if o.GuideURL != "" && !ownPath(o.GuideURL) {
		return fmt.Errorf("studio: the guide URL %q is not a path of the Mixer's origin, such as /guide", o.GuideURL)
	}
	if o.GuideLabel != "" && o.GuideURL == "" {
		return fmt.Errorf("studio: a guide label needs a guide URL")
	}
	if o.Web != nil {
		if _, err := fs.Stat(o.Web, "index.html"); err != nil {
			return fmt.Errorf("studio: the build given in Web has no index.html: %w", err)
		}
	}
	return nil
}

// ownPath reports whether a URL is a path of the Mixer's own origin, so the
// page never sends a browser to another site.
func ownPath(u string) bool {
	return strings.HasPrefix(u, "/") && !strings.HasPrefix(u, "//") && !strings.ContainsAny(u, "\\\r\n")
}

// Extension serves Studio from the Mixer: the page, and the routes of
// Studio's own API. A binary registers it with api.RegisterExtension.
//
// The page and its scripts carry no data, so they take no credentials. The
// address of the Mixer with no path leads to Studio, so a browser that
// opens it does not meet a bare "unauthorized". The other routes carry data
// and take the API token or a session. A read session reaches the log tail
// and the traffic view, and nothing that reads the audit trail.
func Extension(opts Options) (api.Extension, error) {
	if err := opts.validate(); err != nil {
		return nil, err
	}
	return func(deps api.ExtensionDeps) []api.Route {
		routes := []api.Route{
			{Pattern: "GET " + Prefix, Auth: api.AuthNone, Handler: HandlerWith(opts)},
			{Pattern: "GET /{$}", Auth: api.AuthNone, Handler: http.RedirectHandler(Prefix, http.StatusFound)},
		}
		// The load runs: read from the audit trail through the Mixer's own API,
		// and followed live from the reports that the gears publish on the bus.
		runs := &Runs{API: deps.API}
		routes = append(routes,
			api.Route{Pattern: "GET /studio/api/runs", Auth: api.AuthSession, Handler: http.HandlerFunc(runs.List)},
			api.Route{Pattern: "GET /studio/api/runs/{id}", Auth: api.AuthSession, Handler: http.HandlerFunc(runs.One)},
		)
		// The log lines, followed live from the bus while a browser reads them.
		// A reader sees the logs, as GET /api/v1/telemetry/logs gives them.
		tail := NewLogTail(deps.Bus, deps.TelemetrySubject, deps.Log)
		routes = append(routes, api.Route{Pattern: "GET /studio/api/logs/live", Auth: api.AuthSession, Read: true, Handler: http.HandlerFunc(tail.Stream)})
		// The traffic of tapped gears, followed live from the bus while a browser
		// watches, with the fields named from the specs in the store. For a
		// write session Studio opens and renews the taps through the
		// Mixer's API. A read session follows the taps that are open. The
		// stored records are read through the same API, with the same session.
		traffic := NewTraffic(deps.Bus, deps.API, deps.Specs, deps.Log)
		traffic.ReadersSeeClear = opts.ReadersSeeClear
		routes = append(routes,
			api.Route{Pattern: "GET /studio/api/traffic/live", Auth: api.AuthSession, Read: true, Handler: http.HandlerFunc(traffic.Stream)},
			api.Route{Pattern: "GET /studio/api/traffic/spec/{hash}", Auth: api.AuthSession, Read: true, Handler: http.HandlerFunc(traffic.Spec)},
			api.Route{Pattern: "GET /studio/api/traffic/stored", Auth: api.AuthSession, Read: true, Handler: http.HandlerFunc(traffic.Stored)},
			api.Route{Pattern: "GET /studio/api/traffic/message", Auth: api.AuthSession, Read: true, Handler: http.HandlerFunc(traffic.Message)},
		)
		live, err := NewLive(deps.Bus, deps.Log)
		if err != nil {
			// The runs can still be read from the trail without it.
			deps.Log.Error("studio: the live view of runs is off", "error", err)
			return routes
		}
		return append(routes, api.Route{Pattern: "GET /studio/api/runs/live", Auth: api.AuthSession, Handler: http.HandlerFunc(live.Stream)})
	}, nil
}
