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

package sim_responder

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// collector receives the responses a gear emits, from any goroutine.
type collector struct {
	mu  sync.Mutex
	got []*fluxmsg.FluxMsg
	at  []time.Time
}

func (c *collector) emit(m *fluxmsg.FluxMsg) {
	c.mu.Lock()
	c.got = append(c.got, m)
	c.at = append(c.at, time.Now())
	c.mu.Unlock()
}

func (c *collector) responses() []*fluxmsg.FluxMsg {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]*fluxmsg.FluxMsg(nil), c.got...)
}

func (c *collector) last() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at[len(c.at)-1]
}

// startedGear is a responder gear, started, with the given delay settings.
func startedGear(t *testing.T, cfg Config) (*Gear, *collector) {
	t.Helper()
	cfg.Default = map[string]string{"39": "00"}
	g := &Gear{logger: quietLogger(), name: "issuer", cfg: cfg, responder: newTestResponder(t, cfg)}
	c := &collector{}
	require.NoError(t, g.Start(context.Background(), c.emit))
	t.Cleanup(func() { _ = g.Stop() })
	return g, c
}

func numbered(n int) []*fluxmsg.FluxMsg {
	out := make([]*fluxmsg.FluxMsg, n)
	for i := range out {
		out[i] = authRequest()
	}
	return out
}

// A batch of requests that arrive together is answered after one delay, not
// after one delay per request. Answering one at a time takes ten delays.
func TestGear_RequestsWaitTheirDelaysAtTheSameTime(t *testing.T) {
	const delay = 50 * time.Millisecond
	g, c := startedGear(t, Config{Delay: delay.String(), Concurrency: 64})

	start := time.Now()
	for _, req := range numbered(10) {
		require.NoError(t, g.ProcessPort(context.Background(), "in", req))
	}
	assert.Less(t, time.Since(start), delay, "ProcessPort must not wait for the delay")
	require.NoError(t, g.Drain(context.Background()))

	require.Len(t, c.responses(), 10)
	assert.Less(t, c.last().Sub(start), 5*delay,
		"ten requests answered one at a time take ten delays; at the same time, about one")
}

// With two slots, the requests are answered in waves of two.
func TestGear_ConcurrencyBoundsTheResponsesWaiting(t *testing.T) {
	const delay = 30 * time.Millisecond
	g, c := startedGear(t, Config{Delay: delay.String(), Concurrency: 2})

	start := time.Now()
	for _, req := range numbered(6) {
		require.NoError(t, g.ProcessPort(context.Background(), "in", req))
	}
	require.NoError(t, g.Drain(context.Background()))

	require.Len(t, c.responses(), 6)
	assert.GreaterOrEqual(t, c.last().Sub(start), 3*delay, "six requests in waves of two take three delays")
}

// With one slot, the gear answers one request at a time, in the order they
// came.
func TestGear_ConcurrencyOneKeepsTheOrder(t *testing.T) {
	g, c := startedGear(t, Config{Delay: "2ms", DelayJitter: "1ms", Seed: 7, Concurrency: 1})

	reqs := numbered(8)
	for _, req := range reqs {
		require.NoError(t, g.ProcessPort(context.Background(), "in", req))
	}
	require.NoError(t, g.Drain(context.Background()))

	got := c.responses()
	require.Len(t, got, len(reqs))
	for i, resp := range got {
		assert.Equal(t, reqs[i].FluxID, resp.RefFluxID, "response %d", i)
	}
}

// Each response names the request it answers.
func TestResponder_ResponseNamesItsRequest(t *testing.T) {
	r := newTestResponder(t, Config{Default: map[string]string{"39": "00"}})
	req := authRequest()
	resp, _, err := r.Prepare(req)
	require.NoError(t, err)
	assert.Equal(t, req.FluxID, resp.RefFluxID)
}

// The jitter stays inside its bounds, varies, and repeats with the seed.
func TestResponder_SeededJitter(t *testing.T) {
	cfg := Config{Delay: "25ms", DelayJitter: "10ms", Seed: 42, Default: map[string]string{"39": "00"}}
	draw := func() []time.Duration {
		r := newTestResponder(t, cfg)
		out := make([]time.Duration, 50)
		for i := range out {
			_, d, err := r.Prepare(authRequest())
			require.NoError(t, err)
			out[i] = d
		}
		return out
	}
	first := draw()
	seen := map[time.Duration]bool{}
	for _, d := range first {
		assert.GreaterOrEqual(t, d, 15*time.Millisecond)
		assert.LessOrEqual(t, d, 35*time.Millisecond)
		seen[d] = true
	}
	assert.Greater(t, len(seen), 1, "the jitter must vary the delay")
	assert.Equal(t, first, draw(), "the same seed must give the same delays")
}

// A rule's delay replaces the base, and the jitter applies to it. A delay
// below zero waits no time.
func TestResponder_JitterAppliesToTheRuleDelay(t *testing.T) {
	cfg := Config{
		Delay:       "1s",
		DelayJitter: "5ms",
		Seed:        3,
		Default:     map[string]string{"39": "00"},
		Rules:       []ResponderRule{{Name: "Fast", When: "mti == '0100'", Set: map[string]string{"39": "00"}, Delay: "2ms"}},
	}
	r := newTestResponder(t, cfg)
	for range 50 {
		_, d, err := r.Prepare(authRequest())
		require.NoError(t, err)
		assert.GreaterOrEqual(t, d, time.Duration(0))
		assert.LessOrEqual(t, d, 7*time.Millisecond)
	}
}

// Stop drops the responses still waiting, and none goes out after it.
func TestGear_StopDropsTheResponsesWaiting(t *testing.T) {
	g, c := startedGear(t, Config{Delay: "1h"})
	for _, req := range numbered(3) {
		require.NoError(t, g.ProcessPort(context.Background(), "in", req))
	}

	done := make(chan struct{})
	go func() {
		_ = g.Stop()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Stop waited for the delay")
	}
	assert.Empty(t, c.responses())

	require.NoError(t, g.ProcessPort(context.Background(), "in", authRequest()))
	assert.Empty(t, c.responses(), "a stopped gear must not answer")
}

// Drain sends the responses already waiting and answers no new request. A
// drain that runs out of time says so.
func TestGear_DrainSendsTheResponsesWaiting(t *testing.T) {
	g, c := startedGear(t, Config{Delay: "20ms"})
	require.NoError(t, g.ProcessPort(context.Background(), "in", authRequest()))
	require.NoError(t, g.Drain(context.Background()))
	assert.Len(t, c.responses(), 1)

	require.NoError(t, g.ProcessPort(context.Background(), "in", authRequest()))
	assert.Len(t, c.responses(), 1, "a draining gear must not answer a new request")

	slow, _ := startedGear(t, Config{Delay: "1h"})
	require.NoError(t, slow.ProcessPort(context.Background(), "in", authRequest()))
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	assert.Error(t, slow.Drain(ctx))
}

// A request that finds every slot taken waits for one only as long as its
// context lets it.
func TestGear_FullSlotsWaitForTheContext(t *testing.T) {
	g, _ := startedGear(t, Config{Delay: "1h", Concurrency: 1})
	require.NoError(t, g.ProcessPort(context.Background(), "in", authRequest()))

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	req := authRequest()
	req.FluxID = uuid.Must(uuid.NewV7())
	assert.Error(t, g.ProcessPort(ctx, "in", req))

	g.mu.Lock()
	defer g.mu.Unlock()
	assert.EqualValues(t, 1, g.counts.Dropped)
}
