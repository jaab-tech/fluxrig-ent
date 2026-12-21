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
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func writeCatalog(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "catalog.yaml")
	require.NoError(t, os.WriteFile(p, []byte(body), 0o600))
	return p
}

func TestLoadCatalog_Defaults(t *testing.T) {
	c, err := LoadCatalog(writeCatalog(t, `
settings:
  work_dir: /srv/robot/runs
repos:
  engine: {url: "git@example.org:engine.git", trunk: develop, dir: /srv/robot/engine}
suites:
  - {name: topology, repo: engine, target: test-robot-topology, class: functional, expected: 5m}
`))
	require.NoError(t, err)
	assert.Equal(t, DefaultPortOffsets, c.Settings.PortOffsets)
	assert.Equal(t, DefaultStopTimeout, c.Settings.StopTimeout)
	assert.Equal(t, DefaultToxiproxy, c.Settings.Toxiproxy)
	s, ok := c.Suite("topology")
	require.True(t, ok)
	assert.Equal(t, duration(DefaultRunTimeout), c.RunTimeout(s))
}

func TestLoadCatalog_Refuses(t *testing.T) {
	_, err := LoadCatalog(writeCatalog(t, `
settings:
  work_dir: runs
  port_offsets: [2000, 2000]
  stop_timeout: soon
repos:
  engine: {url: "", trunk: main, dir: engine}
suites:
  - {name: Topology, repo: engine, target: "x; rm -rf /", class: smoke}
  - {name: dup, repo: nowhere, target: t, class: load, timeout: -1s}
  - {name: dup, repo: engine, target: t, class: chaos}
`))
	require.Error(t, err)
	for _, want := range []string{
		"work_dir must be an absolute path", "port_offsets: 2000", "stop_timeout", "repos.engine",
		"name \"Topology\"", "not a make target", "class \"smoke\"", "repo \"nowhere\"", "timeout \"-1s\"", "\"dup\" is repeated",
	} {
		assert.Contains(t, err.Error(), want)
	}
}
