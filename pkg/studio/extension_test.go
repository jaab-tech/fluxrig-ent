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
	"html"
	"log/slog"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
	"github.com/jaab-tech/fluxrig/pkg/version"
)

// A read session reaches the page, the log tail and the traffic view, and none of the routes
// that read the audit trail.
func TestReadersReachTheLogTailAndNotTheRuns(t *testing.T) {
	ext, err := Extension(Options{})
	require.NoError(t, err)
	read := map[string]bool{}
	for _, rt := range ext(api.ExtensionDeps{Log: slog.Default()}) {
		read[rt.Pattern] = rt.Read || rt.Auth == api.AuthNone
	}
	require.Equal(t, map[string]bool{
		"GET " + Prefix:                       true,
		"GET /{$}":                            true,
		"GET /studio/api/logs/live":           true,
		"GET /studio/api/traffic/live":        true,
		"GET /studio/api/traffic/spec/{hash}": true,
		"GET /studio/api/traffic/stored":      true,
		"GET /studio/api/traffic/message":     true,
		"GET /studio/api/runs":                false,
		"GET /studio/api/runs/{id}":           false,
		"GET /studio/api/runs/live":           false,
	}, read)
}

// The sign-in URL reaches the page in a meta element, escaped, and only when
// it is set.
func TestTheSignInURLIsInThePage(t *testing.T) {
	page := func(opts Options) string {
		rec := httptest.NewRecorder()
		HandlerWith(opts).ServeHTTP(rec, httptest.NewRequest("GET", Prefix, nil))
		return rec.Body.String()
	}
	require.NotContains(t, page(Options{}), SignInMeta)
	require.Contains(t, page(Options{SignInURL: "/auth/sign-in?a=1&b=2"}),
		`<meta name="`+SignInMeta+`" content="/auth/sign-in?a=1&amp;b=2"></head>`)
}

// The page carries the version of the binary that served it, the same string
// the Mixer reports in /health, so the page can tell when the two differ.
func TestThePageCarriesTheVersionThatServedIt(t *testing.T) {
	rec := httptest.NewRecorder()
	Handler().ServeHTTP(rec, httptest.NewRequest("GET", Prefix+"topology", nil))
	require.Contains(t, rec.Body.String(), `<meta name="`+VersionMeta+`" content="`+html.EscapeString(version.String())+`">`)
}

// A sign-in URL that leaves the Mixer's origin is refused, so the page never
// sends a browser to another site.
func TestASignInURLOfAnotherOriginIsRefused(t *testing.T) {
	for _, bad := range []string{"https://example.org/sign-in", "//example.org/sign-in", "sign-in", "/\\example.org", "/a\r\nb"} {
		_, err := Extension(Options{SignInURL: bad})
		require.Error(t, err, bad)
	}
	_, err := Extension(Options{SignInURL: "/showcase/auth/sign-in"})
	require.NoError(t, err)
}

// The guide link reaches the page in meta elements, escaped, and only when it
// is set. A guide of another origin, or a label with no guide, is refused.
func TestTheGuideIsInThePage(t *testing.T) {
	page := func(opts Options) string {
		rec := httptest.NewRecorder()
		HandlerWith(opts).ServeHTTP(rec, httptest.NewRequest("GET", Prefix, nil))
		return rec.Body.String()
	}
	require.NotContains(t, page(Options{}), GuideMeta)
	got := page(Options{GuideURL: "/showcase/start?a=1&b=2", GuideLabel: "Start <here>"})
	require.Contains(t, got, `<meta name="`+GuideMeta+`" content="/showcase/start?a=1&amp;b=2">`)
	require.Contains(t, got, `<meta name="`+GuideLabelMeta+`" content="Start &lt;here&gt;">`)
	require.NotContains(t, page(Options{GuideURL: "/guide"}), GuideLabelMeta)

	for _, bad := range []Options{{GuideURL: "https://example.org/"}, {GuideURL: "//example.org"}, {GuideLabel: "Start"}} {
		_, err := Extension(bad)
		require.Error(t, err, "%+v", bad)
	}
}
