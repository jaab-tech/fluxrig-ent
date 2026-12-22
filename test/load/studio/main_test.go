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
	"context"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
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

// A Mixer that marks its session cookie Secure gets it back over http, where
// it sent it from: the standard jar alone drops it for an address that is not
// a loopback.
func TestASecureSessionCookieGoesBackOverHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			http.SetCookie(w, &http.Cookie{Name: "fluxrig_session", Value: "s1", Path: "/", HttpOnly: true, Secure: true})
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if c, err := r.Cookie("fluxrig_session"); err != nil || c.Value != "s1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	// The jar sends a Secure cookie to a loopback address over http, as a
	// browser does. A Mixer reached by its name in a container network is no
	// loopback, so the client dials the test server under such a name.
	base := "http://mixer.internal"
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}
	status := func(jar http.CookieJar) int {
		client := &http.Client{Jar: jar, Transport: &http.Transport{DialContext: dial}}
		resp, err := client.Post(base+"/api/v1/session", "application/json", nil)
		require.NoError(t, err)
		_ = resp.Body.Close()
		resp, err = client.Get(base + "/api/v1/racks")
		require.NoError(t, err)
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	std, _ := cookiejar.New(nil)
	require.Equal(t, http.StatusUnauthorized, status(std), "the standard jar keeps the Secure cookie off http")
	ours, _ := cookiejar.New(nil)
	require.Equal(t, http.StatusOK, status(httpJar{ours}))
}
