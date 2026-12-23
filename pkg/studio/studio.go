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

// Package studio serves fluxrig Studio, the browser application built
// from ../../studio with Vite. The build output is committed in web/, so the
// Mixer serves it with no Node at run time and Go alone builds fluxrig-ent.
package studio

import (
	"bytes"
	"embed"
	"html"
	"io/fs"
	"net/http"
	"strings"

	"github.com/jaab-tech/fluxrig/pkg/version"
)

//go:embed all:web
var webFiles embed.FS

// Prefix is where the Mixer serves Studio.
const Prefix = "/studio/"

// ContentSecurityPolicy is the policy of every answer under Prefix. The build
// has no inline script or style, and the Mixer serves every file the page
// loads.
const ContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; " +
	"img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'"

// immutable is the caching of a built asset: its name carries the hash of its
// content, so a name never names other bytes.
const immutable = "public, max-age=31536000, immutable"

// SignInMeta names the meta element of the page that carries Options.SignInURL.
const SignInMeta = "fluxrig-sign-in-url"

// GuideMeta and GuideLabelMeta name the meta elements of the page that carry
// Options.GuideURL and Options.GuideLabel.
const (
	GuideMeta      = "fluxrig-guide-url"
	GuideLabelMeta = "fluxrig-guide-label"
)

// VersionMeta names the meta element of the page that carries the version of
// the binary that served it. The Mixer reports its own version in /health; the
// page compares the two and asks for a reload when they differ, as they do
// after an upgrade or behind a balancer during a rolling upgrade.
const VersionMeta = "fluxrig-version"

// StudioVersionMeta names the meta element that carries Studio's own release,
// the version of fluxrig-ent that built it. The fluxrig version does not name
// it: the two are released on their own lines.
const StudioVersionMeta = "fluxrig-studio-version"

// Version is the release of fluxrig-ent this binary was built from, such as
// v0.3.1. The build sets it from the VERSION file; a build that does not
// leaves it empty, and the page then names Studio by its commit.
var Version string

// Handler serves Studio's files under Prefix, with the default options.
func Handler() http.Handler { return HandlerWith(Options{}) }

// HandlerWith serves Studio's files under Prefix. A path that names a file of
// the build gets the file. Any other path is a route of the client and gets the
// page itself, also when it holds a dot (a version tag such as v1.0.0). A
// missing file under assets/ is a 404: the page is not a script. The page is
// never cached, so a Mixer that is upgraded serves its own Studio at once.
func HandlerWith(opts Options) http.Handler {
	web := opts.Web
	if web == nil {
		var err error
		web, err = fs.Sub(webFiles, "web")
		if err != nil {
			// web is embedded at build time; a missing directory is a broken build.
			panic("studio: the embedded build is missing: " + err.Error())
		}
	}
	files := http.FileServer(http.FS(web))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", ContentSecurityPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			h.Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rel := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, strings.TrimSuffix(Prefix, "/")), "/")
		if rel == "" || !isFile(web, rel) && !strings.HasPrefix(rel, "assets/") {
			h.Set("Cache-Control", "no-store")
			serveIndex(w, web, opts)
			return
		}
		if strings.HasPrefix(rel, "assets/") {
			h.Set("Cache-Control", immutable)
		} else {
			h.Set("Cache-Control", "no-store")
		}
		req := r.Clone(r.Context())
		req.URL.Path = "/" + rel
		files.ServeHTTP(w, req)
	})
}

// isFile reports whether the build holds a file at rel.
func isFile(web fs.FS, rel string) bool {
	info, err := fs.Stat(web, rel)
	return err == nil && !info.IsDir()
}

func serveIndex(w http.ResponseWriter, web fs.FS, opts Options) {
	page, err := fs.ReadFile(web, "index.html")
	if err != nil {
		http.Error(w, "studio: the embedded build has no index.html", http.StatusInternalServerError)
		return
	}
	meta := `<meta name="` + VersionMeta + `" content="` + html.EscapeString(version.String()) + `">`
	if Version != "" {
		meta += `<meta name="` + StudioVersionMeta + `" content="` + html.EscapeString(Version) + `">`
	}
	if opts.SignInURL != "" {
		meta += `<meta name="` + SignInMeta + `" content="` + html.EscapeString(opts.SignInURL) + `">`
	}
	if opts.GuideURL != "" {
		meta += `<meta name="` + GuideMeta + `" content="` + html.EscapeString(opts.GuideURL) + `">`
		if opts.GuideLabel != "" {
			meta += `<meta name="` + GuideLabelMeta + `" content="` + html.EscapeString(opts.GuideLabel) + `">`
		}
	}
	page = bytes.Replace(page, []byte("</head>"), []byte(meta+"</head>"), 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(page)
}
