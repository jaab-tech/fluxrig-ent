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
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func get(t *testing.T, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	Handler().ServeHTTP(rec, httptest.NewRequest(method, path, nil))
	return rec
}

// builtAsset names one file the build wrote under assets/, by its extension.
func builtAsset(t *testing.T, ext string) string {
	t.Helper()
	entries, err := fs.ReadDir(webFiles, "web/assets")
	require.NoError(t, err)
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ext) {
			return e.Name()
		}
	}
	t.Fatalf("the build wrote no %s asset", ext)
	return ""
}

// The page and every route of the client are the same index.html, never
// cached, with the content security policy. A route that ends in a version
// tag holds a dot and is still a route, not a file.
func TestTheStudioPageIsServedForEveryRoute(t *testing.T) {
	for _, p := range []string{"/studio/", "/studio/topology", "/studio/runs/run-1", "/studio/store/scenario/switch/v1.0.0", "/studio/scenarios/a.b"} {
		rec := get(t, http.MethodGet, p)
		require.Equal(t, http.StatusOK, rec.Code, p)
		require.Contains(t, rec.Body.String(), `<div id="root">`, p)
		require.Equal(t, "text/html; charset=utf-8", rec.Header().Get("Content-Type"), p)
		require.Equal(t, "no-store", rec.Header().Get("Cache-Control"), p)
		require.Equal(t, ContentSecurityPolicy, rec.Header().Get("Content-Security-Policy"), p)
		require.Equal(t, "nosniff", rec.Header().Get("X-Content-Type-Options"), p)
	}
}

// A built asset is named by its hash, so it is cached for good.
func TestBuiltAssetsAreImmutable(t *testing.T) {
	for _, ext := range []string{".js", ".css"} {
		name := builtAsset(t, ext)
		rec := get(t, http.MethodGet, "/studio/assets/"+name)
		require.Equal(t, http.StatusOK, rec.Code, name)
		require.Equal(t, immutable, rec.Header().Get("Cache-Control"), name)
		require.Equal(t, ContentSecurityPolicy, rec.Header().Get("Content-Security-Policy"), name)
	}
}

// The page loads nothing from outside the Mixer and runs no inline script, so
// the policy can forbid both.
func TestThePageLoadsOnlyItsOwnFiles(t *testing.T) {
	page, err := fs.ReadFile(webFiles, "web/index.html")
	require.NoError(t, err)
	html := string(page)
	require.NotContains(t, html, "http://")
	require.NotContains(t, html, "https://")
	require.NotRegexp(t, `<script(?:\s[^>]*)?>[^<\s]`, html, "an inline script would need 'unsafe-inline'")
	require.NotContains(t, html, "<style")
}

func TestTheLicenceNoticeIsServed(t *testing.T) {
	rec := get(t, http.MethodGet, "/studio/licenses.txt")
	require.Equal(t, http.StatusOK, rec.Code)
	require.Contains(t, rec.Body.String(), "License:")
}

// The notice names every third-party work in the build, also those that are
// not an npm package of the bundle: the vendored CALM source with its NOTICE
// (Apache-2.0 asks that a distribution carries it), and the CSS frameworks.
// elkjs is the one copyleft work, and its entry says where its source is.
func TestTheLicenceNoticeNamesEveryBundledWork(t *testing.T) {
	notice := get(t, http.MethodGet, "/studio/licenses.txt").Body.String()
	for _, want := range []string{
		"Name: @finos/calm-diagram and @finos/calm-models",
		"This product includes software developed at the Fintech Open Source Foundation",
		"Name: tailwindcss",
		"Name: daisyui",
		"Name: elkjs",
		"Repository: https://github.com/kieler/elkjs",
	} {
		require.Contains(t, notice, want)
	}
}

func TestUnknownAssetAndWritesAreRefused(t *testing.T) {
	require.Equal(t, http.StatusNotFound, get(t, http.MethodGet, "/studio/assets/missing.js").Code)
	rec := get(t, http.MethodPost, "/studio/")
	require.Equal(t, http.StatusMethodNotAllowed, rec.Code)
	require.Equal(t, "GET, HEAD", rec.Header().Get("Allow"))
}
