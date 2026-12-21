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
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"sync"
	"time"
)

// tail follows the events file of a run and hands each complete line on.
type tail struct {
	path  string
	every time.Duration
	emit  func(map[string]any)

	mu    sync.Mutex
	paths map[string]string // the result files the run named, by kind
}

func newTail(path string, every time.Duration, emit func(map[string]any)) *tail {
	return &tail{path: path, every: every, emit: emit, paths: map[string]string{}}
}

// follow reads until ctx ends, then reads what is left once more.
func (t *tail) follow(ctx context.Context) {
	var offset int64
	var partial []byte
	ticker := time.NewTicker(t.every)
	defer ticker.Stop()
	for {
		offset, partial = t.read(offset, partial)
		select {
		case <-ctx.Done():
			t.read(offset, partial)
			return
		case <-ticker.C:
		}
	}
}

func (t *tail) read(offset int64, partial []byte) (int64, []byte) {
	f, err := os.Open(t.path)
	if errors.Is(err, os.ErrNotExist) {
		return offset, partial
	}
	if err != nil {
		return offset, partial
	}
	defer f.Close()
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return offset, partial
	}
	r := bufio.NewReader(f)
	for {
		chunk, err := r.ReadBytes('\n')
		offset += int64(len(chunk))
		partial = append(partial, chunk...)
		if err != nil {
			// No newline yet: the rest of the line comes in a later read.
			return offset, partial
		}
		line := bytes.TrimSpace(partial)
		partial = nil
		if len(line) == 0 {
			continue
		}
		var ev map[string]any
		if json.Unmarshal(line, &ev) != nil {
			continue
		}
		if ev["event"] == "file" {
			kind, _ := ev["kind"].(string)
			path, _ := ev["path"].(string)
			t.mu.Lock()
			t.paths[kind] = path
			t.mu.Unlock()
		}
		t.emit(ev)
	}
}

// files are the result files the run named, by kind.
func (t *tail) files() map[string]string {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make(map[string]string, len(t.paths))
	for k, v := range t.paths {
		out[k] = v
	}
	return out
}
