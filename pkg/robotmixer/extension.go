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

// Package robotmixer is the Mixer side of the Robot runners: the routes that
// list the runners, start and stop runs, stream their events and serve their
// reports, and the records of the runs in the audit trail. It talks to the
// runners on the bus through package wire only, so the Mixer does not link
// the code of a runner.
package robotmixer

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/jaab-tech/fluxrig/pkg/mixer/api"
	"github.com/jaab-tech/fluxrig/pkg/record"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// Prefix is the path of every route of the extension.
const Prefix = "/robot/api/"

// Actions of the records that the extension writes to the audit trail.
const (
	ActionRunStart = "robot.run.start"
	ActionRunStop  = "robot.run.stop"
	ActionRunEnd   = "robot.run.end"
)

// Extension returns the Robot extension of the Mixer.
func Extension(opts Options) (api.Extension, error) {
	opts, err := opts.withDefaults()
	if err != nil {
		return nil, err
	}
	return func(deps api.ExtensionDeps) []api.Route {
		m := newMixer(opts, deps)
		m.start()
		return m.routes()
	}, nil
}

// Mixer serves the routes of the extension and keeps the records of the
// runs. Its work on the bus ends when the connection closes.
type Mixer struct {
	opts Options
	nc   *nats.Conn
	js   jetstream.JetStream
	api  http.Handler
	emit func(context.Context, record.Event)
	log  *slog.Logger

	mu      sync.Mutex
	sub     *nats.Subscription
	stopped chan struct{}

	// recorded holds the runs whose record this Mixer wrote or found in the
	// trail, by runner and run, so the catch-up does not read the trail for
	// them again. It keeps only the runs that the runners still report.
	recMu    sync.Mutex
	recorded map[runKey]bool
	now      func() time.Time
}

func newMixer(opts Options, deps api.ExtensionDeps) *Mixer {
	m := &Mixer{
		opts: opts, nc: deps.Bus, api: deps.API, emit: deps.Emit, log: deps.Log,
		stopped: make(chan struct{}), recorded: map[runKey]bool{}, now: time.Now,
	}
	if m.log == nil {
		m.log = slog.Default()
	}
	if m.emit == nil {
		m.emit = func(context.Context, record.Event) {}
	}
	if m.nc != nil {
		js, err := jetstream.New(m.nc)
		if err != nil {
			m.log.Error("robot: the reports are off: no JetStream on the bus", "error", err)
		} else {
			m.js = js
		}
	}
	return m
}

// start creates the bucket of the reports and follows the ends of the runs.
// Without a bus there is nothing to start: the routes that need it answer
// 503.
func (m *Mixer) start() {
	if m.nc == nil {
		return
	}
	if m.js != nil {
		go m.ensureBucket()
	}
	sub, err := m.nc.Subscribe(wire.AllEvents, m.onEvent)
	if err != nil {
		m.log.Error("robot: the runs are not recorded in the audit trail", "error", err)
		return
	}
	m.mu.Lock()
	m.sub = sub
	m.mu.Unlock()
	go m.catchUpLoop()
}

// Close stops the work on the bus. A Mixer whose bus closes stops by itself.
func (m *Mixer) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	select {
	case <-m.stopped:
		return
	default:
	}
	close(m.stopped)
	if m.sub != nil {
		_ = m.sub.Unsubscribe()
	}
}

// ensureBucket creates the bucket of the reports, and tries again until it
// exists or the bus closes. Every Mixer of a cluster does it: the second
// one finds the bucket with the same configuration.
func (m *Mixer) ensureBucket() {
	for {
		ctx, cancel := context.WithTimeout(context.Background(), m.opts.RequestTimeout)
		_, err := m.js.CreateOrUpdateObjectStore(ctx, jetstream.ObjectStoreConfig{
			Bucket:      m.opts.Bucket,
			Description: "fluxrig Robot reports, each named by the SHA-256 of its content",
			Storage:     jetstream.FileStorage,
			Replicas:    m.opts.Replicas,
			TTL:         m.opts.MaxAge,
			MaxBytes:    m.opts.MaxBytes,
		})
		cancel()
		if err == nil {
			m.log.Info("robot: the bucket of the reports is ready", "bucket", m.opts.Bucket)
			return
		}
		select {
		case <-m.stopped:
			return
		default:
		}
		if m.nc.IsClosed() {
			return
		}
		m.log.Warn("robot: cannot create the bucket of the reports, trying again", "bucket", m.opts.Bucket, "retry", m.opts.BucketRetry, "error", err)
		t := time.NewTimer(m.opts.BucketRetry)
		select {
		case <-m.stopped:
			t.Stop()
			return
		case <-t.C:
		}
	}
}

// callAPI calls the Mixer's API in process, past its authentication.
func (m *Mixer) callAPI(ctx context.Context, path string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	if m.api == nil {
		rec.Code = http.StatusServiceUnavailable
		return rec
	}
	req := httptest.NewRequest(http.MethodGet, path, nil).WithContext(ctx)
	m.api.ServeHTTP(rec, req)
	return rec
}
