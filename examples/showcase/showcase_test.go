// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1

// Package showcase tests the example of the fluxrig showcase: the spec and
// the scenario that https://demo.fluxrig.org runs. The scenario's own mapping
// turns sample Bitcoin transactions into messages, the engine's codec encodes
// and decodes them by the spec, and the responder decides by the scenario's
// rules. What runs on the Rack is the same code.
package showcase

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/warpstreamlabs/bento/public/bloblang"
	"github.com/warpstreamlabs/bento/public/service"
	"gopkg.in/yaml.v3"

	_ "github.com/warpstreamlabs/bento/public/components/io"
	_ "github.com/warpstreamlabs/bento/public/components/pure"

	"github.com/jaab-tech/fluxrig-ent/pkg/gears/sim_responder"
	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec"
	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec/sdl"
	"github.com/jaab-tech/fluxrig/pkg/idgen"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
)

var (
	specPath     = filepath.Join("specs", "showcase.yaml")
	scenarioPath = filepath.Join("scenarios", "showcase.yaml")
)

// scenario is the part of the scenario file this test reads.
type scenario struct {
	Meta struct {
		Version string `yaml:"version"`
	} `yaml:"meta"`
	Gears []struct {
		Name   string         `yaml:"name"`
		Type   string         `yaml:"type"`
		Config map[string]any `yaml:"config"`
	} `yaml:"gears"`
}

func loadScenario(t *testing.T) scenario {
	t.Helper()
	b, err := os.ReadFile(scenarioPath)
	if err != nil {
		t.Fatal(err)
	}
	var s scenario
	if err := yaml.Unmarshal(b, &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func gearConfig(t *testing.T, s scenario, name string) map[string]any {
	t.Helper()
	for _, g := range s.Gears {
		if g.Name == name {
			return g.Config
		}
	}
	t.Fatalf("the scenario has no gear %q", name)
	return nil
}

// txMapping returns the last mapping of the source: the one that turns a
// transaction into a settlement instruction.
func txMapping(t *testing.T, s scenario) *bloblang.Executor {
	t.Helper()
	cfg := gearConfig(t, s, "public-source")
	procs := cfg["bento"].(map[string]any)["pipeline"].(map[string]any)["processors"].([]any)
	last := procs[len(procs)-1].(map[string]any)["mapping"].(string)
	exe, err := bloblang.Parse(last)
	if err != nil {
		t.Fatalf("the transaction mapping does not parse: %v", err)
	}
	return exe
}

type gearCtx struct {
	sdk.GearContext
	config map[string]any
}

func (g *gearCtx) Config() map[string]any   { return g.config }
func (g *gearCtx) Emitter() sdk.PortEmitter { return g }

// Emit drops what a gear sends on a named port: the codec returns its result.
func (g *gearCtx) Emit(string, *fluxmsg.FluxMsg) error { return nil }
func (g *gearCtx) Logger() *slog.Logger                { return slog.New(slog.DiscardHandler) }
func (g *gearCtx) GearName() string                    { return "pipeline-test" }
func (g *gearCtx) GearID() uint64                      { return 1 }
func (g *gearCtx) Context() context.Context {
	return context.Background()
}

func newCodec(t *testing.T, direction string) *codec.Gear {
	t.Helper()
	g := &codec.Gear{}
	if err := g.Init(&gearCtx{config: map[string]any{"spec_path": specPath, "direction": direction, "on_error": "reject"}}); err != nil {
		t.Fatalf("the %s codec does not load the spec: %v", direction, err)
	}
	return g
}

type ids struct{}

func (ids) NextFluxID() (uuid.UUID, error)          { return uuid.NewV7() }
func (ids) NextEntityID(idgen.EntityType) uuid.UUID { return uuid.New() }

func newResponder(t *testing.T, s scenario) *sim_responder.Responder {
	t.Helper()
	content, err := os.ReadFile(specPath)
	if err != nil {
		t.Fatal(err)
	}
	semantic, err := sdl.ParseSemantic(content)
	if err != nil {
		t.Fatalf("the spec's semantic layer does not parse: %v", err)
	}
	_, meta, err := sdl.LoadSpecContent(content, "")
	if err != nil {
		t.Fatalf("the spec does not load: %v", err)
	}
	raw, err := yaml.Marshal(gearConfig(t, s, "responder"))
	if err != nil {
		t.Fatal(err)
	}
	var cfg sim_responder.Config
	if err := yaml.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if want := "showcase:v" + semantic.Version; cfg.Spec != want {
		t.Fatalf("the responder names spec %q, want %q (the version in specs/showcase.yaml)", cfg.Spec, want)
	}
	cfg.Delay = "0ms"
	r := sim_responder.NewResponder(semantic, meta, cfg, ids{})
	r.SetLogger(slog.New(slog.DiscardHandler))
	return r
}

// tx is one transaction of /api/mempool/recent, with the price that the
// branch of the source adds. A price of 0 means none was added.
func tx(txid string, fee, vsize, value, price int64) map[string]any {
	m := map[string]any{"txid": txid, "fee": fee, "vsize": vsize, "value": value}
	if price > 0 {
		m["price_usd"] = price
	}
	return m
}

func instruction(t *testing.T, exe *bloblang.Executor, a map[string]any) *fluxmsg.FluxMsg {
	t.Helper()
	b, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	out, err := service.NewMessage(b).BloblangQuery(exe)
	if err != nil {
		t.Fatalf("the transaction mapping fails: %v", err)
	}
	if out == nil {
		return nil
	}
	data, err := out.AsStructured()
	if err != nil {
		t.Fatal(err)
	}
	msg := fluxmsg.New()
	for k, v := range data.(map[string]any) {
		msg.Data[k] = v
	}
	mti, _ := out.MetaGet("iso8583.mti")
	msg.Metadata["iso8583.mti"] = mti
	return msg
}

func str(t *testing.T, m *fluxmsg.FluxMsg, key string) string {
	t.Helper()
	v, ok := m.Get(key)
	if !ok {
		return ""
	}
	switch s := v.(type) {
	case string:
		return s
	case []byte:
		return string(s)
	default:
		return fmt.Sprint(v)
	}
}

const sampleTxid = "2ecd32d655e17f339ec1d37055755865e33d13685f66f492162724d29d4d9bd5"

// A transaction goes the whole way: mapping, encoding, decoding, decision,
// encoding of the decision, and decoding again. Each step uses the spec.
func TestTransactionBecomesASettlementAndADecision(t *testing.T) {
	s := loadScenario(t)
	exe := txMapping(t, s)
	enc, dec := newCodec(t, "encode"), newCodec(t, "decode")
	resp := newResponder(t, s)
	ctx := context.Background()

	cases := []struct {
		name               string
		fee, vsize, value  int64
		price              int64
		wantAmount         string
		wantFacts          string
		wantCode, wantAuth string
	}{
		{"a small payment with a priority fee is approved", 3120, 208, 205624, 45470, "000000009350", "P00150000000000020562400454702ecd32d655e17f33", "00", "yes"},
		{"exactly the limit is approved", 200, 100, 20000000, 50000, "000001000000", "S00020000000002000000000500002ecd32d655e17f33", "00", "yes"},
		{"one cent above the limit is declined", 100, 100, 20000020, 50000, "000001000001", "E00010000000002000002000500002ecd32d655e17f33", "61", "no"},
		{"five bitcoin are declined", 50, 100, 500000000, 45470, "000022735000", "B00005000000050000000000454702ecd32d655e17f33", "61", "no"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := instruction(t, exe, tx(sampleTxid, tc.fee, tc.vsize, tc.value, tc.price))
			wire, err := enc.Process(ctx, req)
			if err != nil {
				t.Fatalf("encode the instruction: %v", err)
			}
			got := fluxmsg.New()
			got.RawPayload = wire.RawPayload
			got, err = dec.Process(ctx, got)
			if err != nil {
				t.Fatalf("decode the instruction: %v", err)
			}
			if mti := got.Metadata["iso8583.mti"]; mti != "0200" {
				t.Fatalf("MTI = %q, want 0200", mti)
			}
			if v := str(t, got, "iso8583.field.4"); v != tc.wantAmount {
				t.Errorf("DE 4 = %q, want %q", v, tc.wantAmount)
			}
			if v := str(t, got, "iso8583.field.3"); v != "400000" {
				t.Errorf("DE 3 = %q, want 400000", v)
			}
			if v := str(t, got, "iso8583.field.48"); v != tc.wantFacts {
				t.Errorf("DE 48 = %q, want %q", v, tc.wantFacts)
			}
			if v := str(t, got, "fee_band"); v != tc.wantFacts[0:1] {
				t.Errorf("part alias fee_band = %q, want %q", v, tc.wantFacts[0:1])
			}
			if v := str(t, got, "iso8583.field.43"); !strings.HasPrefix(v, "Bitcoin network via mempool.space") {
				t.Errorf("DE 43 = %q", v)
			}

			reply, err := resp.ProcessRequest(ctx, got)
			if err != nil {
				t.Fatalf("the responder: %v", err)
			}
			replyWire, err := enc.Process(ctx, reply)
			if err != nil {
				t.Fatalf("encode the decision: %v", err)
			}
			back := fluxmsg.New()
			back.RawPayload = replyWire.RawPayload
			back, err = dec.Process(ctx, back)
			if err != nil {
				t.Fatalf("decode the decision: %v", err)
			}
			if mti := back.Metadata["iso8583.mti"]; mti != "0210" {
				t.Fatalf("MTI = %q, want 0210", mti)
			}
			if v := str(t, back, "iso8583.field.39"); v != tc.wantCode {
				t.Errorf("DE 39 = %q, want %q", v, tc.wantCode)
			}
			auth := str(t, back, "iso8583.field.38")
			if (auth != "") != (tc.wantAuth == "yes") {
				t.Errorf("DE 38 = %q, want an authorization code: %s", auth, tc.wantAuth)
			}
			for _, de := range []string{"2", "3", "4", "7", "11", "41", "43", "48", "49"} {
				if a, b := str(t, got, "iso8583.field."+de), str(t, back, "iso8583.field."+de); a != b {
					t.Errorf("DE %s: the decision has %q, the instruction %q; the spec says echo", de, b, a)
				}
			}
		})
	}
}

// The whole source builds as a Bento stream: the input, the caches, the
// rate limit and every processor, not only the last mapping. Building does
// not connect, so the test needs no network.
func TestSourceConfigBuilds(t *testing.T) {
	cfg := gearConfig(t, loadScenario(t), "public-source")["bento"].(map[string]any)
	stream := map[string]any{}
	for k, v := range cfg {
		stream[k] = v
	}
	stream["output"] = map[string]any{"drop": map[string]any{}}
	raw, err := yaml.Marshal(stream)
	if err != nil {
		t.Fatal(err)
	}
	b := service.NewStreamBuilder()
	if err := b.SetYAML(string(raw)); err != nil {
		t.Fatalf("the source config does not parse: %v", err)
	}
	if _, err := b.Build(); err != nil {
		t.Fatalf("the source config does not build: %v", err)
	}
}

// A transaction with no price is dropped: an amount of zero would be a false
// approval.
func TestNoPriceNoInstruction(t *testing.T) {
	exe := txMapping(t, loadScenario(t))
	if msg := instruction(t, exe, tx(sampleTxid, 100, 100, 1000, 0)); msg != nil {
		t.Fatalf("a transaction with no price made an instruction: %v", msg.Data)
	}
}

// The tap explains every field and part of a message from the spec: Studio
// shows nothing without a name.
func TestEveryFieldAndPartHasANameAndAMeaning(t *testing.T) {
	content, err := os.ReadFile(specPath)
	if err != nil {
		t.Fatal(err)
	}
	spec, err := sdl.ParseSemantic(content)
	if err != nil {
		t.Fatal(err)
	}
	for de, f := range spec.Fields {
		if f.Name == "" || f.Meaning == "" {
			t.Errorf("DE %d has no name or no meaning", de)
		}
		for i, p := range f.Subfields.Parts {
			if p.Name == "" || p.Meaning == "" {
				t.Errorf("DE %d, part %d has no name or no meaning", de, i+1)
			}
		}
	}
	for mti, m := range spec.Messages.Catalog {
		if m.Name == "" || m.Meaning == "" {
			t.Errorf("message %s has no name or no meaning", mti)
		}
	}
}
