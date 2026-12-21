// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1

package sim_responder

import (
	"context"
	"log/slog"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
)

// A rule on a part of a field, such as field(3.1), reads that part: by the
// alias the decoding codec stores it under, or by its own key. It never reads
// the whole field, so a rule on a part cannot load clean and never match.
func TestResponder_RuleOnAPartReadsThePart(t *testing.T) {
	meta := createTestFieldMeta(t)
	if meta.SubAliases[3] == nil {
		meta.SubAliases[3] = map[string]string{}
	}
	meta.SubAliases[3]["1"] = "txn_type"

	cfg := Config{
		Delay:   "1ms",
		Default: map[string]string{"39": "00"},
		Rules: []ResponderRule{
			{Name: "Cash", When: "field(3.1) == '01'", Set: map[string]string{"39": "57"}},
		},
	}

	cases := []struct {
		name string
		data map[string]any
		want string
	}{
		{"part under its alias", map[string]any{"iso8583.field.3": "011020", "txn_type": "01"}, "57"},
		{"part under its own key", map[string]any{"iso8583.field.3.1": "01"}, "57"},
		{"another value of the part", map[string]any{"iso8583.field.3": "001020", "txn_type": "00"}, "00"},
		{"no part in the message", map[string]any{"iso8583.field.3": "01"}, "00"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := NewResponder(createTestSpec(t), meta, cfg, &mockIDGenerator{})
			r.SetLogger(slog.New(slog.NewTextHandler(&testingLogWriter{t}, nil)))
			data := map[string]any{"iso8583.field.11": "000001", "iso8583.field.41": "TERM0001"}
			for k, v := range tc.data {
				data[k] = v
			}
			req := &fluxmsg.FluxMsg{
				FluxID:   func() uuid.UUID { id, _ := uuid.NewV7(); return id }(),
				Metadata: map[string]string{"iso8583.mti": "0200"},
				Data:     data,
			}
			resp, err := r.ProcessRequest(context.Background(), req)
			require.NoError(t, err)
			assert.Equal(t, tc.want, getRespField(resp, "iso8583.field.39"))
		})
	}
}
