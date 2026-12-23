// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1

package sim_responder

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// authRequest is a 0100 with the fields the reference spec's rules read.
func authRequest() *fluxmsg.FluxMsg {
	return &fluxmsg.FluxMsg{
		FluxID:   func() uuid.UUID { id, _ := uuid.NewV7(); return id }(),
		Metadata: map[string]string{"iso8583.mti": "0100"},
		Data: map[string]any{
			"iso8583.field.2":  "4111111111111111",
			"iso8583.field.11": "000001",
			"iso8583.field.4":  "10000",
			"iso8583.field.41": "TERM0001",
		},
	}
}

// With no default in the gear's configuration, the responder answers with the
// spec's own responder defaults: the protocol says what the scheme sends.
func TestResponder_AnswersWithTheSpecsDefaultsWhenConfigHasNone(t *testing.T) {
	r := NewResponder(createTestSpec(t), createTestFieldMeta(t), Config{Delay: "10ms"}, &mockIDGenerator{})
	r.SetLogger(quietLogger())

	resp, err := r.ProcessRequest(context.Background(), authRequest())
	require.NoError(t, err)
	assert.Equal(t, "00", getRespField(resp, "iso8583.field.39"), "the spec's default for 39")
	assert.NotEmpty(t, getRespField(resp, "iso8583.field.38"), "the spec's default for 38, $AUTH")
}

// A key the gear configures overrides the spec for that run; the rest still come
// from the spec.
func TestResponder_ConfigOverridesTheSpecKeyByKey(t *testing.T) {
	cfg := Config{Delay: "10ms", Default: map[string]string{"39": "05"}}
	r := NewResponder(createTestSpec(t), createTestFieldMeta(t), cfg, &mockIDGenerator{})
	r.SetLogger(quietLogger())

	resp, err := r.ProcessRequest(context.Background(), authRequest())
	require.NoError(t, err)
	assert.Equal(t, "05", getRespField(resp, "iso8583.field.39"), "the configured value wins")
	assert.NotEmpty(t, getRespField(resp, "iso8583.field.38"), "the spec still supplies 38")
}

// The gear no longer carries a hidden approval: 39=00 came from a built-in
// default, and now it has to come from the spec or the configuration.
func TestDefaultConfigCarriesNoHiddenResponse(t *testing.T) {
	assert.Empty(t, DefaultConfig().Default)
}

// overLimit is the authorization the reference spec's first responder rule
// declines: an amount over 1,000,000.
func overLimit() *fluxmsg.FluxMsg {
	m := authRequest()
	m.Data["iso8583.field.4"] = "2000000"
	return m
}

// With no rules in the gear's configuration, the responder applies the spec's
// own responder rules: over the limit is a decline the protocol defines.
func TestResponder_AppliesTheSpecsRulesWhenConfigHasNone(t *testing.T) {
	r := NewResponder(createTestSpec(t), createTestFieldMeta(t), Config{Delay: "10ms"}, &mockIDGenerator{})
	r.SetLogger(quietLogger())
	require.NoError(t, r.Validate())

	resp, err := r.ProcessRequest(context.Background(), overLimit())
	require.NoError(t, err)
	assert.Equal(t, "51", getRespField(resp, "iso8583.field.39"), "the spec's rule for an amount over the limit")

	resp, err = r.ProcessRequest(context.Background(), authRequest())
	require.NoError(t, err)
	assert.Equal(t, "00", getRespField(resp, "iso8583.field.39"), "no rule holds, so the default answers")
}

// Rules in the configuration replace the spec's as a whole: the spec's case
// does not reappear behind them.
func TestResponder_ConfiguredRulesReplaceTheSpecsRules(t *testing.T) {
	cfg := Config{Delay: "10ms", Rules: []ResponderRule{
		{Name: "Small", When: "field(4) < 100", Set: map[string]string{"39": "13"}},
	}}
	r := NewResponder(createTestSpec(t), createTestFieldMeta(t), cfg, &mockIDGenerator{})
	r.SetLogger(quietLogger())

	resp, err := r.ProcessRequest(context.Background(), overLimit())
	require.NoError(t, err)
	assert.Equal(t, "00", getRespField(resp, "iso8583.field.39"), "the spec's over-limit rule is replaced")
}

// An empty list written in the configuration means no rules at all.
func TestResponder_AnEmptyRuleListTurnsTheSpecsRulesOff(t *testing.T) {
	cfg := Config{Delay: "10ms", RulesWritten: true}
	r := NewResponder(createTestSpec(t), createTestFieldMeta(t), cfg, &mockIDGenerator{})
	r.SetLogger(quietLogger())

	resp, err := r.ProcessRequest(context.Background(), overLimit())
	require.NoError(t, err)
	assert.Equal(t, "00", getRespField(resp, "iso8583.field.39"))
}
