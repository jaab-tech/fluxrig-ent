// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1

package sim_source

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec"
	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec/sdl"
)

// The reference generator writes traffic that its own spec accepts. A
// generator that broke the rules of the spec it was written in would teach
// whoever enforces that spec to ignore its violations.
func TestTheReferenceGeneratorWritesTrafficItsSpecAccepts(t *testing.T) {
	spec, meta, _ := loadTestSpec(t)
	v, err := sdl.NewValidator(spec)
	require.NoError(t, err)
	gen := NewGenerator(spec, meta, Config{Seed: 7}, &mockIDGenerator{})
	gen.SetLogger(slog.New(slog.NewTextHandler(io.Discard, nil)))

	byEntry := map[string]int{}
	for i := 0; i < 400; i++ {
		msg, err := gen.Generate()
		require.NoError(t, err)
		if msg == nil {
			continue
		}
		values := map[int]string{}
		for de := 1; de <= 128; de++ {
			if x, ok := msg.Get(fmt.Sprintf("iso8583.field.%d", de)); ok {
				values[de] = fmt.Sprint(x)
			}
		}
		mti := msg.Metadata["iso8583.mti"]
		m := &partialMessage{mti: mti, fieldVals: values, spec: spec}
		for _, x := range v.Validate(m) {
			t.Errorf("message %d (%s) breaks its spec: %s", i, mti, x)
		}
		if mti != "0100" && mti != "0200" {
			continue
		}
		require.NotEmpty(t, values[2], "a %s carries no card number", mti)
		entry, _ := m.Field(22, []string{"1"})
		byEntry[entry]++
		_, icc := values[55]
		switch entry {
		case "05", "07":
			require.True(t, icc, "a chip read (%s) carries no DE 55", values[22])
		case "90":
			require.False(t, icc, "a stripe read (%s) carries DE 55", values[22])
		}
	}
	// Each entry mode the generator lists came up, so each branch above ran.
	for _, entry := range []string{"05", "07", "90"} {
		require.Positive(t, byEntry[entry], "no request with entry mode %s in 400 messages", entry)
	}
}

// The same holds on the wire. Each generated message is packed into a frame
// with the spec and read back as a decoding codec reads it, rules included: the
// codec pads, keeps the width of what it reads and cuts the parts the rules
// name, and a value that is right before the codec can be wrong after it.
func TestTheReferenceGeneratorTrafficPassesItsSpecOnTheWire(t *testing.T) {
	spec, meta, content := loadTestSpec(t)
	gen := NewGenerator(spec, meta, Config{Seed: 11}, &mockIDGenerator{})
	gen.SetLogger(slog.New(slog.NewTextHandler(io.Discard, nil)))

	read := 0
	for i := 0; i < 60; i++ {
		msg, err := gen.Generate()
		require.NoError(t, err)
		if msg == nil {
			continue
		}
		fields := map[string]string{}
		for de := 2; de <= 128; de++ {
			x, ok := msg.Get(fmt.Sprintf("iso8583.field.%d", de))
			if !ok {
				continue
			}
			if b, isBytes := x.([]byte); isBytes {
				fields[fmt.Sprint(de)] = hex.EncodeToString(b)
			} else {
				fields[fmt.Sprint(de)] = fmt.Sprint(x)
			}
		}
		mti := msg.Metadata["iso8583.mti"]
		doc, err := json.Marshal(map[string]any{"mti": mti, "fields": fields})
		require.NoError(t, err)
		frame, err := codec.Pack(content, doc)
		require.NoError(t, err, "message %d (%s) does not pack: %v", i, mti, fields)
		got, err := codec.Inspect(content, frame, false)
		require.NoError(t, err)
		require.Nil(t, got.Failure, "message %d (%s) does not read back", i, mti)
		require.True(t, got.RulesChecked)
		for _, x := range got.Violations {
			t.Errorf("message %d (%s) breaks its spec on the wire: %s", i, mti, x)
		}
		read++
	}
	require.Positive(t, read)
}
