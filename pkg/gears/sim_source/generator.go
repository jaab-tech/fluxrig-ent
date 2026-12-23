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

package sim_source

import (
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jaab-tech/fluxrig-ent/pkg/gears/simmacro"
	"github.com/jaab-tech/fluxrig/pkg/fluxmsg"
	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec/sdl"
	"github.com/jaab-tech/fluxrig/pkg/sdk"
	"gopkg.in/yaml.v3"
)

// SimValue mirrors sdl.simValue (unexported) for simulation value generation.
type SimValue struct {
	Choose struct {
		From    string         `yaml:"from"`
		Weights map[string]int `yaml:"weights"`
	} `yaml:"choose"`
	// Raw carries a scalar literal or macro verbatim, mirrored from
	// sdl.simValue.Raw. expandSimValue expands it when no choice
	// is present.
	Raw string `yaml:"-"`
	// Options is a choice written as a list, mirrored from
	// sdl.simValue.Options: one entry is drawn by weight.
	Options []sdl.SimOption `yaml:"-"`
}

// Generator resolves ISO8583 field values from a spec's simulation section
// into fields-only fluxMsg, the same shape codec_iso8583's decode direction
// produces. It never packs wire bytes: that stays a codec gear's job.
type Generator struct {
	// mu serializes Generate with the resets and the change of seed: the generation
	// loop and the control commands run on different goroutines.
	mu          sync.Mutex
	spec        *sdl.Spec
	meta        *sdl.FieldMeta
	cfg         Config
	idgen       sdk.IDGenerator
	logger      *slog.Logger
	loc         *time.Location   // the zone $NOW and $RRN render in
	clock       func() time.Time // replaced by tests; nil reads the machine's clock
	rand        *rand.Rand
	seqCounters map[string]uint64
	stanCounter uint64
	rrnCounter  uint64
	// Simulation data extracted from spec (unexported in sdl, so we mirror it)
	simDefaults  map[int]SimValue
	simTemplates map[string]map[int]SimValue
	// whens holds each `when` of the spec, parsed once. A nil entry is one that
	// did not parse, which the loader has already refused.
	whens map[string]*sdl.WhenExpr
	// expandedHex is set when the last expansion was $HEX, whose value goes on
	// the message as bytes.
	expandedHex bool
}

// NewGenerator creates a new generator.
func NewGenerator(spec *sdl.Spec, meta *sdl.FieldMeta, cfg Config, idgen sdk.IDGenerator) *Generator {
	src := rand.NewPCG(uint64(cfg.Seed), uint64(cfg.Seed>>32))

	// Extract simulation data from spec (using reflection since sdl.simulation is unexported)
	simDefaults, simTemplates := extractSimulationData(spec)

	return &Generator{
		spec:         spec,
		meta:         meta,
		cfg:          cfg,
		idgen:        idgen,
		loc:          zoneOf(cfg.Timezone),
		rand:         rand.New(src),
		seqCounters:  make(map[string]uint64),
		simDefaults:  simDefaults,
		simTemplates: simTemplates,
	}
}

// NewGeneratorFromContent creates a new generator from raw spec content.
// This allows parsing the simulation section which is unexported in sdl.Spec.
func NewGeneratorFromContent(specContent []byte, spec *sdl.Spec, meta *sdl.FieldMeta, cfg Config, idgen sdk.IDGenerator) *Generator {
	src := rand.NewPCG(uint64(cfg.Seed), uint64(cfg.Seed>>32))

	// Parse simulation section from raw content
	simDefaults, simTemplates := parseSimulationFromContent(specContent)

	return &Generator{
		spec:         spec,
		meta:         meta,
		cfg:          cfg,
		idgen:        idgen,
		loc:          zoneOf(cfg.Timezone),
		rand:         rand.New(src),
		seqCounters:  make(map[string]uint64),
		simDefaults:  simDefaults,
		simTemplates: simTemplates,
	}
}

// parseSimulationFromContent parses the x-fluxrig-simulation section from raw YAML content.
func parseSimulationFromContent(content []byte) (map[int]SimValue, map[string]map[int]SimValue) {
	var doc struct {
		Spec struct {
			Simulation struct {
				Mix []struct {
					Use    string `yaml:"use"`
					Weight int    `yaml:"weight"`
				} `yaml:"mix"`
				Defaults  map[int]simValueRaw            `yaml:"defaults"`
				Templates map[string]map[int]simValueRaw `yaml:"templates"`
			} `yaml:"x-fluxrig-simulation"`
		} `yaml:"spec"`
	}
	if err := yaml.Unmarshal(content, &doc); err != nil {
		return nil, nil
	}

	// Convert simValueRaw to SimValue
	defaults := make(map[int]SimValue)
	for k, v := range doc.Spec.Simulation.Defaults {
		defaults[k] = SimValue{
			Choose: struct {
				From    string         `yaml:"from"`
				Weights map[string]int `yaml:"weights"`
			}{
				From:    v.Choose.From,
				Weights: v.Choose.Weights,
			},
		}
		// Handle scalar values (plain strings like "$NOW")
		if v.Choose.From == "" && v.Raw != "" {
			defaults[k] = SimValue{
				Choose: struct {
					From    string         `yaml:"from"`
					Weights map[string]int `yaml:"weights"`
				}{
					From:    v.Raw,
					Weights: nil,
				},
			}
		}
	}

	templates := make(map[string]map[int]SimValue)
	for mti, tmpl := range doc.Spec.Simulation.Templates {
		templates[mti] = make(map[int]SimValue)
		for k, v := range tmpl {
			templates[mti][k] = SimValue{
				Choose: struct {
					From    string         `yaml:"from"`
					Weights map[string]int `yaml:"weights"`
				}{
					From:    v.Choose.From,
					Weights: v.Choose.Weights,
				},
			}
			if v.Choose.From == "" && v.Raw != "" {
				templates[mti][k] = SimValue{
					Choose: struct {
						From    string         `yaml:"from"`
						Weights map[string]int `yaml:"weights"`
					}{
						From:    v.Raw,
						Weights: nil,
					},
				}
			}
		}
	}

	return defaults, templates
}

// HasValueSource reports whether there is anything to build a message from: the
// simulation section of the spec, or defaults, templates or set values in the gear's
// own configuration.
func (g *Generator) HasValueSource() bool {
	return len(g.simDefaults) > 0 || len(g.simTemplates) > 0 ||
		len(g.cfg.Defaults) > 0 || len(g.cfg.Templates) > 0 || len(g.cfg.Set) > 0
}

// knownMacros are the macros expandMacro implements.
var knownMacros = map[string]bool{
	"PAN": true, "STAN": true, "RRN": true, "SEQ": true, "RAND": true,
	"UUID": true, "NOW": true, "ENUM": true, "INVALID": true, "AUTH": true,
	"HEX": true,
}

// Validate checks the gear's field overrides the way Generate would use them, so
// that a scenario with a mistake fails when it is applied and not by silently
// generating the wrong thing: resolveFieldMap drops a key that names no field
// with no error, and expandMacro's default case returns an unknown $MACRO
// literally, so neither catches a mistake on its own.
func (g *Generator) Validate() error {
	if err := g.validateFieldMap(g.cfg.Defaults); err != nil {
		return fmt.Errorf("defaults: %w", err)
	}
	if err := g.validateFieldMap(g.cfg.Set); err != nil {
		return fmt.Errorf("set: %w", err)
	}
	mtis := make([]string, 0, len(g.cfg.Templates))
	for mti := range g.cfg.Templates {
		mtis = append(mtis, mti)
	}
	sort.Strings(mtis)
	for _, mti := range mtis {
		if err := g.validateFieldMap(g.cfg.Templates[mti]); err != nil {
			return fmt.Errorf("templates[%s]: %w", mti, err)
		}
	}
	return nil
}

// validateFieldMap checks the keys and the macros of a map of field overrides
// (Defaults, Set, or one MTI's Templates entry).
func (g *Generator) validateFieldMap(fields map[string]string) error {
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if id, err := strconv.Atoi(k); err == nil {
			if id <= 0 {
				return fmt.Errorf("field %q: a field number must be positive", k)
			}
		} else if _, ok := g.meta.IDByAlias[k]; !ok {
			for id, subs := range g.meta.SubAliases {
				if _, isSub := subs[k]; isSub {
					return fmt.Errorf("%q names a subfield of field %d: set the whole field", k, id)
				}
			}
			return fmt.Errorf("%q is neither a field number nor an alias of the spec", k)
		}
		v := fields[k]
		if name := simmacro.Name(v); strings.HasPrefix(v, "$") {
			if !knownMacros[name] {
				return fmt.Errorf("field %q: unknown macro %q", k, "$"+name)
			}
			if err := simmacro.ValidateArgs(name, v); err != nil {
				return fmt.Errorf("field %q: %w", k, err)
			}
		}
	}
	return nil
}

// ResetCounters resets all sequence counters (STAN, RRN, named sequences)
// to their initial state. This is used for deterministic testing.
func (g *Generator) ResetCounters() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.resetLocked()
}

// Reseed sets a new seed and resets the counters and the random generator to it: the
// same seed reproduces the same sequence.
func (g *Generator) Reseed(seed int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.cfg.Seed = seed
	g.resetLocked()
}

func (g *Generator) resetLocked() {
	g.stanCounter = 0
	g.rrnCounter = 0
	g.seqCounters = make(map[string]uint64)
	// Re-seed the random generator based on config seed
	g.rand = rand.New(rand.NewPCG(uint64(g.cfg.Seed), uint64(g.cfg.Seed>>32)))
}

// ResetStanCounter resets the STAN counter to zero for deterministic testing.
func (g *Generator) ResetStanCounter() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.stanCounter = 0
}

// simValueRaw is a raw version that can unmarshal both scalar and mapping nodes.
type simValueRaw struct {
	Choose struct {
		From    string         `yaml:"from"`
		Weights map[string]int `yaml:"weights"`
	} `yaml:"choose"`
	Raw string `yaml:"-"` // For scalar values
}

func (v *simValueRaw) UnmarshalYAML(node *yaml.Node) error {
	if node.Kind == yaml.ScalarNode {
		v.Raw = node.Value
		return nil
	}
	type raw simValueRaw
	var out raw
	if err := node.Decode(&out); err != nil {
		return err
	}
	*v = simValueRaw(out)
	return nil
}

// extractSimulationData extracts the simulation defaults and templates from the spec.
// Uses reflection since sdl.simulation is unexported.
func extractSimulationData(spec *sdl.Spec) (map[int]SimValue, map[string]map[int]SimValue) {
	rv := reflect.ValueOf(spec).Elem()
	simField := rv.FieldByName("Simulation")
	if !simField.IsValid() {
		return nil, nil
	}

	var defaults map[int]SimValue
	var templates map[string]map[int]SimValue

	// Extract Defaults
	defaultsField := simField.FieldByName("Defaults")
	if defaultsField.IsValid() && defaultsField.Kind() == reflect.Map {
		defaults = make(map[int]SimValue)
		for _, key := range defaultsField.MapKeys() {
			if key.Kind() == reflect.Int {
				val := defaultsField.MapIndex(key)
				if val.IsValid() {
					defaults[int(key.Int())] = toSimValue(val.Interface())
				}
			}
		}
	}

	// Extract Templates
	templatesField := simField.FieldByName("Templates")
	if templatesField.IsValid() && templatesField.Kind() == reflect.Map {
		templates = make(map[string]map[int]SimValue)
		for _, key := range templatesField.MapKeys() {
			if key.Kind() == reflect.String {
				mti := key.String()
				val := templatesField.MapIndex(key)
				if val.IsValid() && val.Kind() == reflect.Map {
					templates[mti] = make(map[int]SimValue)
					for _, fkey := range val.MapKeys() {
						if fkey.Kind() == reflect.Int {
							fval := val.MapIndex(fkey)
							if fval.IsValid() {
								templates[mti][int(fkey.Int())] = toSimValue(fval.Interface())
							}
						}
					}
				}
			}
		}
	}

	return defaults, templates
}

func (g *Generator) SetLogger(logger *slog.Logger) {
	g.logger = logger
}

// toSimValue converts the unexported sdl.simValue to our local SimValue using reflection.
func toSimValue(v any) SimValue {
	rv := reflect.ValueOf(v)
	if rv.Kind() != reflect.Struct {
		return SimValue{}
	}
	result := SimValue{}
	chooseField := rv.FieldByName("Choose")
	if chooseField.IsValid() {
		fromField := chooseField.FieldByName("From")
		if fromField.IsValid() && fromField.Kind() == reflect.String {
			result.Choose.From = fromField.String()
		}
		weightsField := chooseField.FieldByName("Weights")
		if weightsField.IsValid() && weightsField.Kind() == reflect.Map {
			result.Choose.Weights = make(map[string]int)
			for _, key := range weightsField.MapKeys() {
				if key.Kind() == reflect.String {
					val := weightsField.MapIndex(key)
					if val.IsValid() && val.Kind() == reflect.Int {
						result.Choose.Weights[key.String()] = int(val.Int())
					}
				}
			}
		}
	}
	rawField := rv.FieldByName("Raw")
	if rawField.IsValid() && rawField.Kind() == reflect.String {
		result.Raw = rawField.String()
	}
	if optsField := rv.FieldByName("Options"); optsField.IsValid() && optsField.CanInterface() {
		if opts, ok := optsField.Interface().([]sdl.SimOption); ok {
			result.Options = opts
		}
	}
	return result
}

// isEmptySimValue checks if a simValue is empty (neither choose.from
// nor a scalar Raw).
func isEmptySimValue(v any) bool {
	rv := reflect.ValueOf(v)
	if rv.Kind() != reflect.Struct {
		return true
	}
	chooseField := rv.FieldByName("Choose")
	if chooseField.IsValid() {
		if fromField := chooseField.FieldByName("From"); fromField.IsValid() && fromField.String() != "" {
			return false
		}
	}
	if optsField := rv.FieldByName("Options"); optsField.IsValid() && optsField.Kind() == reflect.Slice && optsField.Len() > 0 {
		return false
	}
	rawField := rv.FieldByName("Raw")
	return !rawField.IsValid() || rawField.String() == ""
}

// Generate produces one FluxMsg with a valid ISO8583 message.
func (g *Generator) Generate() (*fluxmsg.FluxMsg, error) {
	g.mu.Lock()
	defer g.mu.Unlock()

	// Select MTI from mix
	mti := g.selectMTI()
	if mti == "" {
		return nil, fmt.Errorf("no MTI selected from mix")
	}

	// Get message rules for this MTI
	msgRules := g.spec.Messages.Catalog[mti]
	if msgRules.Flow == "response" {
		// Responses are generated by sim_responder, not here
		return nil, nil
	}

	// Build field values for this MTI
	fieldValues := make(map[int]string)

	// Apply Set (highest precedence) - resolve aliases to field numbers
	setFields := g.resolveFieldMap(g.cfg.Set)
	g.logger.Debug("Set fields", "setFields", setFields, "cfg.Set", g.cfg.Set)

	// Apply per-MTI template
	templateFields := g.resolveFieldMap(g.cfg.Templates[mti])

	// Apply defaults
	defaultFields := g.resolveFieldMap(g.cfg.Defaults)

	// Determine which fields are mandatory/optional for this MTI. A field whose
	// rule depends on a condition is decided after the others are generated,
	// because the condition reads them.
	requiredFields, conditional := g.determineFields(mti)

	// Ensure Set fields are included in output even if not in spec
	for fieldID := range setFields {
		found := false
		for _, f := range requiredFields {
			if f == fieldID {
				found = true
				break
			}
		}
		if !found {
			requiredFields = append(requiredFields, fieldID)
		}
	}

	binary := map[int]bool{}
	generate := func(fieldID int) {
		// Skip if already set by Set
		if _, ok := setFields[fieldID]; ok {
			return
		}
		g.expandedHex = false
		defer func() { binary[fieldID] = g.expandedHex }()

		// Check template
		if val, ok := templateFields[fieldID]; ok {
			fieldValues[fieldID] = g.expandMacro(val, fieldID, fieldValues)
			return
		}

		// Check defaults
		if val, ok := defaultFields[fieldID]; ok {
			fieldValues[fieldID] = g.expandMacro(val, fieldID, fieldValues)
			return
		}

		// Check spec simulation defaults
		if val, exists := g.spec.Simulation.Defaults[fieldID]; exists && !isEmptySimValue(val) {
			fieldValues[fieldID] = g.expandSimValue(toSimValue(val), fieldID, fieldValues)
			return
		}

		// Check spec simulation template for this MTI
		if tmpl, exists := g.spec.Simulation.Templates[mti]; exists {
			if val, exists := tmpl[fieldID]; exists && !isEmptySimValue(val) {
				fieldValues[fieldID] = g.expandSimValue(toSimValue(val), fieldID, fieldValues)
				return
			}
		}

		// Synthesize from field's value domain
		fieldValues[fieldID] = g.synthesizeField(fieldID, fieldValues)
	}

	// Generate values for each required field
	for _, fieldID := range requiredFields {
		generate(fieldID)
	}

	// The conditional fields, decided by the first rule whose condition holds
	// on what was generated. A Set value is what the message will carry, so
	// the conditions read it as written.
	seen := make(map[int]string, len(fieldValues)+len(setFields))
	for k, v := range fieldValues {
		seen[k] = v
	}
	for k, v := range setFields {
		seen[k] = v
	}
	subject := &partialMessage{mti: mti, fieldVals: seen, spec: g.spec}
	for _, fieldID := range conditional {
		if _, ok := setFields[fieldID]; ok {
			continue
		}
		if g.includes(fieldID, mti, subject) {
			generate(fieldID)
		}
	}

	// Apply Set values (override everything). Sorted by field ID: expandMacro
	// draws from g.rand for $RAND/$AUTH/etc, and map iteration order is
	// randomized per run, so an unsorted range here consumes the RNG stream
	// in a different order every run even with an identical seed.
	setIDs := make([]int, 0, len(setFields))
	for fieldID := range setFields {
		setIDs = append(setIDs, fieldID)
	}
	sort.Ints(setIDs)
	for _, fieldID := range setIDs {
		g.expandedHex = false
		fieldValues[fieldID] = g.expandMacro(setFields[fieldID], fieldID, fieldValues)
		binary[fieldID] = g.expandedHex
	}

	// Create FluxMsg. sim_source is a logic gear: it resolves field values
	// and hands them to the pipeline as data, exactly like codec_iso8583's
	// own decode output. It never touches the wire format itself; a
	// downstream codec_iso8583 gear packs the bytes, same as it would for a
	// real counterparty's traffic.
	fluxID, _ := g.idgen.NextFluxID()
	msg := &fluxmsg.FluxMsg{
		FluxID: fluxID,
		Data:   make(map[string]any),
		Metadata: map[string]string{
			"iso8583.mti": mti,
			"sim.seed":    strconv.FormatInt(g.cfg.Seed, 10),
		},
	}

	// Add field data for tracing and downstream logic. Keys go through Set
	// (nested maps for dotted keys): dot-aware readers (codec encode
	// gap-fill, when-evaluators) cannot see flat assignments. Skip empty
	// values: an ungenerated field must be absent, not present-but-empty.
	// An empty alias key (e.g. track2) is picked up downstream by
	// alias-prioritizing encoders and fails content validation there.
	for fieldID, val := range fieldValues {
		if val == "" {
			continue
		}
		var stored any = val
		if binary[fieldID] {
			stored, _ = hex.DecodeString(val) // macroHEX returns hex that decodes
		}
		key := fmt.Sprintf("iso8583.field.%d", fieldID)
		_ = msg.Set(key, stored)
		if alias, ok := g.meta.Aliases[fieldID]; ok {
			_ = msg.Set(alias, stored)
		}
	}

	return msg, nil
}

// selectMTI selects an MTI from the mix using weights.
func (g *Generator) selectMTI() string {
	mix := g.cfg.Mix
	if len(mix) == 0 {
		// Use spec's simulation mix
		for _, m := range g.spec.Simulation.Mix {
			mix = append(mix, MixEntry{Use: m.Use})
		}
	}
	if len(mix) == 0 {
		// Default to first request MTI in catalog, by sorted key: map
		// iteration order is randomized per run, and this path must give
		// the same answer every time for the same spec.
		mtis := make([]string, 0, len(g.spec.Messages.Catalog))
		for mti := range g.spec.Messages.Catalog {
			mtis = append(mtis, mti)
		}
		sort.Strings(mtis)
		for _, mti := range mtis {
			if g.spec.Messages.Catalog[mti].Flow == "request" {
				return mti
			}
		}
		return ""
	}

	totalWeight := 0
	for _, m := range mix {
		totalWeight += m.Weight
	}
	if totalWeight == 0 {
		return mix[0].Use
	}

	r := g.rand.IntN(totalWeight)
	for _, m := range mix {
		r -= m.Weight
		if r < 0 {
			return m.Use
		}
	}
	return mix[len(mix)-1].Use
}

// determineFields returns the fields that should be present for the given
// MTI, and apart from them the fields whose presence depends on a condition.
// The first rule of a field for the MTI decides it, as the validator decides
// it: when that rule has a condition, the field is conditional, and includes
// decides it once the other fields have values. Both lists are sorted, for
// deterministic behavior.
func (g *Generator) determineFields(mti string) (fields, conditional []int) {
	for fieldID, field := range g.spec.Fields {
		for _, rule := range field.Messages {
			if !ruleCovers(rule, mti) {
				continue
			}
			if strings.TrimSpace(rule.When) != "" {
				conditional = append(conditional, fieldID)
			} else if rule.Usage == "mandatory" || rule.Usage == "optional" {
				fields = append(fields, fieldID)
			}
			break
		}
	}
	sort.Ints(fields)
	sort.Ints(conditional)
	return fields, conditional
}

func ruleCovers(rule sdl.MessageRule, mti string) bool {
	for _, code := range rule.Codes() {
		if code == mti {
			return true
		}
	}
	return false
}

// includes decides a conditional field: the first rule for the MTI whose
// condition holds on the message so far, or that has none, says whether the
// field is present. A field no rule decides is left out.
func (g *Generator) includes(fieldID int, mti string, m *partialMessage) bool {
	for _, rule := range g.spec.Fields[fieldID].Messages {
		if !ruleCovers(rule, mti) {
			continue
		}
		if when := strings.TrimSpace(rule.When); when != "" {
			expr := g.when(when)
			if expr == nil || !expr.Eval(m) {
				continue
			}
		}
		return rule.Usage == "mandatory" || rule.Usage == "optional"
	}
	return false
}

// when returns a condition parsed once, with each element compared the way its
// format says, as the validator compares it.
func (g *Generator) when(src string) *sdl.WhenExpr {
	if expr, ok := g.whens[src]; ok {
		return expr
	}
	if g.whens == nil {
		g.whens = map[string]*sdl.WhenExpr{}
	}
	expr, err := sdl.ParseWhen(src)
	if err != nil {
		g.whens[src] = nil
		return nil
	}
	expr.BindKinds(func(ref sdl.FieldRef) string {
		f, ok := g.spec.Fields[ref.DE]
		if !ok || len(ref.Subs) > 0 {
			return ""
		}
		return f.Format.Kind
	})
	g.whens[src] = expr
	return expr
}

// pickOption draws one entry of a choice written as a list, by weight. An
// entry with no weight counts as 1.
func (g *Generator) pickOption(opts []sdl.SimOption) string {
	weight := func(o sdl.SimOption) int {
		if o.Weight <= 0 {
			return 1
		}
		return o.Weight
	}
	total := 0
	for _, o := range opts {
		total += weight(o)
	}
	r := g.rand.IntN(total)
	for _, o := range opts {
		r -= weight(o)
		if r < 0 {
			return o.Value
		}
	}
	return opts[len(opts)-1].Value
}

// resolveFieldMap converts a map with string keys (field numbers or aliases) to field ID map.
func (g *Generator) resolveFieldMap(input map[string]string) map[int]string {
	result := make(map[int]string)
	for k, v := range input {
		fieldID := g.resolveFieldKey(k)
		if fieldID > 0 {
			result[fieldID] = v
		}
	}
	return result
}

// resolveFieldKey resolves a field key (number or alias) to field ID.
func (g *Generator) resolveFieldKey(key string) int {
	// Try as number first
	if id, err := strconv.Atoi(key); err == nil {
		return id
	}
	// Try as alias
	if id, ok := g.meta.IDByAlias[key]; ok {
		return id
	}
	// Try subfield alias
	for fieldID, subs := range g.meta.SubAliases {
		if _, ok := subs[key]; ok {
			return fieldID // Return parent field ID; subfield handling would need more work
		}
	}
	return 0
}

// expandMacro expands a macro string into a concrete value.
func (g *Generator) expandMacro(template string, fieldID int, currentVals map[int]string) string {
	// Handle macros: $PAN, $STAN, $RRN, $SEQ, $RAND, $UUID, $NOW, $ENUM, $INVALID, $AUTH
	if !strings.HasPrefix(template, "$") {
		return template
	}

	parts := strings.SplitN(template[1:], "(", 2)
	macro := parts[0]
	var args string
	if len(parts) > 1 {
		args = strings.TrimSuffix(parts[1], ")")
	}

	switch macro {
	case "PAN":
		return g.macroPAN(args)
	case "STAN":
		return g.macroSTAN()
	case "RRN":
		return g.macroRRN()
	case "SEQ":
		return g.macroSEQ(args)
	case "RAND":
		return g.macroRAND(args)
	case "UUID":
		return g.macroUUID()
	case "NOW":
		return g.macroNOW(fieldID)
	case "ENUM":
		return g.macroENUM(fieldID)
	case "INVALID":
		return g.macroINVALID(fieldID)
	case "AUTH":
		return g.macroAUTH()
	case "HEX":
		return g.macroHEX(template, args)
	default:
		return template // Unknown macro, return as-is
	}
}

// macroHEX is a binary value written as hex, such as the chip data of DE 55.
// The message carries its bytes, as a decoded binary field does: text cannot
// hold them on the bus. The hex may be grouped with spaces. Hex that does not
// decode is returned as written, as an unknown macro is.
func (g *Generator) macroHEX(template, args string) string {
	h := strings.ToUpper(strings.Join(strings.Fields(args), ""))
	if _, err := hex.DecodeString(h); err != nil || h == "" {
		return template
	}
	g.expandedHex = true
	return h
}

// expandSimValue expands a SimValue into a concrete value.
// Handles both enum references (choose.from = "enum_name") and macros (e.g., "$SEQ(1)").
func (g *Generator) expandSimValue(val SimValue, fieldID int, currentVals map[int]string) string {
	if len(val.Options) > 0 {
		return g.expandMacro(g.pickOption(val.Options), fieldID, currentVals)
	}
	if val.Choose.From != "" {
		// If it looks like a macro (starts with $), expand it as a macro
		if strings.HasPrefix(val.Choose.From, "$") {
			return g.expandMacro(val.Choose.From, fieldID, currentVals)
		}
		// Otherwise treat as enum reference
		return g.chooseFromEnum(val.Choose.From, val.Choose.Weights)
	}
	if val.Raw != "" {
		// Scalar literal or macro ($SEQ, $RAND, $RRN, $NOW, plain
		// text like "000000"): expandMacro covers both shapes.
		return g.expandMacro(val.Raw, fieldID, currentVals)
	}
	return ""
}

// synthesizeField generates a value from the field's declared value domain.
func (g *Generator) synthesizeField(fieldID int, currentVals map[int]string) string {
	field, ok := g.spec.Fields[fieldID]
	if !ok {
		return ""
	}

	// Check for value set reference
	if field.ValuesRef != "" {
		if enum, ok := g.spec.Enums[field.ValuesRef]; ok && len(enum.Values) > 0 {
			return g.chooseFromEnum(field.ValuesRef, nil)
		}
	}

	// Check format kind
	switch field.Format.Kind {
	case "pan":
		return g.macroPAN("")
	case "amount":
		return g.macroRAND("1,999999")
	case "date", "time", "datetime":
		if s, ok := g.renderDeclared(field.Format.Layout); ok {
			return s
		}
		switch field.Format.Kind {
		case "date":
			return g.now().Format("0102") // MMDD
		case "time":
			return g.now().Format("150405") // hhmmss
		default:
			return g.now().Format("0102150405") // MMDDhhmmss
		}
	}

	// Default: empty
	return ""
}

func (g *Generator) chooseFromEnum(enumName string, weights map[string]int) string {
	enum, ok := g.spec.Enums[enumName]
	if !ok || len(enum.Values) == 0 {
		return ""
	}

	keys := make([]string, 0, len(enum.Values))
	for k := range enum.Values {
		keys = append(keys, k)
	}
	// Sort for deterministic behavior
	sort.Strings(keys)

	if len(weights) > 0 {
		// A value the weights do not list counts as 1, in the total as in the
		// draw: counting it only in the draw starved the values after it.
		weight := func(k string) int {
			if w := weights[k]; w > 0 {
				return w
			}
			return 1
		}
		total := 0
		for _, k := range keys {
			total += weight(k)
		}
		r := g.rand.IntN(total)
		for _, k := range keys {
			r -= weight(k)
			if r < 0 {
				return k
			}
		}
		return keys[len(keys)-1]
	}

	return keys[g.rand.IntN(len(keys))]
}

// Macro implementations

// macroUUID draws a UUID from the seeded generator, like every other macro, so that a
// run replays exactly. It has the layout of a version 4 UUID. A version 7 UUID carries
// the clock and cannot be reproduced.
func (g *Generator) macroUUID() string {
	var b [16]byte
	binary.BigEndian.PutUint64(b[:8], g.rand.Uint64())
	binary.BigEndian.PutUint64(b[8:], g.rand.Uint64())
	b[6] = b[6]&0x0f | 0x40 // version 4
	b[8] = b[8]&0x3f | 0x80 // variant 10
	return uuid.UUID(b).String()
}

func (g *Generator) macroPAN(args string) string {
	prefix := "4111"
	length := 16
	parts := simmacro.Args(args)
	if len(parts) >= 1 && parts[0] != "" {
		prefix = parts[0]
	}
	if len(parts) >= 2 {
		// A length under two digits leaves no room for the check digit: keep the default.
		if l, err := strconv.Atoi(parts[1]); err == nil && l >= 2 {
			length = l
		}
	}

	// Generate PAN with Luhn check digit
	body := prefix
	for len(body) < length-1 {
		body += fmt.Sprintf("%d", g.rand.IntN(10))
	}
	body = body[:length-1]

	// Calculate Luhn check digit
	sum := 0
	alt := true
	for i := len(body) - 1; i >= 0; i-- {
		d := int(body[i] - '0')
		if alt {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
		alt = !alt
	}
	checkDigit := (10 - (sum % 10)) % 10
	return body + strconv.Itoa(checkDigit)
}

func (g *Generator) macroSTAN() string {
	g.stanCounter++
	return fmt.Sprintf("%06d", g.stanCounter%1000000)
}

func (g *Generator) macroRRN() string {
	g.rrnCounter++
	// RRN format: YYMMDD + 6-digit sequence
	return g.now().Format("060102") + fmt.Sprintf("%06d", g.rrnCounter%1000000)
}

func (g *Generator) macroSEQ(args string) string {
	name := "default"
	start := uint64(1)
	if parts := simmacro.Args(args); len(parts) > 0 {
		if parts[0] != "" {
			name = parts[0]
		}
		if len(parts) >= 2 {
			if s, err := strconv.ParseUint(parts[1], 10, 64); err == nil {
				start = s
			}
		}
	}
	counter := g.seqCounters[name]
	if counter == 0 {
		counter = start
	}
	g.seqCounters[name] = counter + 1
	return fmt.Sprintf("%d", counter)
}

func (g *Generator) macroRAND(args string) string {
	min, max := 0, 999999
	parts := simmacro.Args(args)
	if len(parts) >= 1 {
		if v, err := strconv.Atoi(parts[0]); err == nil {
			min = v
		}
	}
	if len(parts) >= 2 {
		if v, err := strconv.Atoi(parts[1]); err == nil {
			max = v
		}
	}
	if max < min {
		max = min
	}
	return strconv.Itoa(min + g.rand.IntN(max-min+1))
}

func (g *Generator) macroNOW(fieldID int) string {
	field, ok := g.spec.Fields[fieldID]
	if !ok {
		return g.now().Format("0102150405")
	}
	// The layout the spec declares for the field wins: DE 14 is YYMM and DE 13 is MMDD.
	if s, ok := simmacro.Render(g.now(), field.Format.Layout); ok {
		return s
	}
	switch field.Format.Kind {
	case "date":
		// Use standard date layouts for ISO8583
		// Expiry dates (DE 14) use YYMM, others use MMDD
		return g.now().Format("0102") // MMDD
	case "time":
		return g.now().Format("150405") // HHMMSS
	case "datetime":
		return g.now().Format("0102150405") // MMDDhhmmss
	default:
		return g.now().Format("0102150405")
	}
}

func (g *Generator) macroENUM(fieldID int) string {
	field, ok := g.spec.Fields[fieldID]
	if !ok || field.ValuesRef == "" {
		return ""
	}
	return g.chooseFromEnum(field.ValuesRef, nil)
}

func (g *Generator) macroINVALID(fieldID int) string {
	field, ok := g.spec.Fields[fieldID]
	if !ok || field.ValuesRef == "" {
		return "INVALID"
	}
	enum, ok := g.spec.Enums[field.ValuesRef]
	if !ok || !enum.Closed || len(enum.Values) == 0 {
		return "INVALID"
	}
	// Find a value not in the enum
	for i := 0; i < 1000; i++ {
		candidate := fmt.Sprintf("%02d", i)
		if _, exists := enum.Values[candidate]; !exists {
			return candidate
		}
	}
	return "99" // Fallback
}

func (g *Generator) macroAUTH() string {
	// Generate 6-character alphanumeric auth code
	const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	result := make([]byte, 6)
	for i := range result {
		result[i] = chars[g.rand.IntN(len(chars))]
	}
	return string(result)
}

// partialMessage implements sdl.Subject for when expression evaluation on partial messages.
type partialMessage struct {
	mti       string
	fieldVals map[int]string
	// spec places the positional parts a condition reads, such as 22.1.
	spec *sdl.Spec
}

func (p *partialMessage) MTI() string { return p.mti }

// Field reads an element, or one positional part of it at the place the
// spec's wire section gives the part, as the codec reads decoded traffic.
func (p *partialMessage) Field(de int, subs []string) (string, bool) {
	val, ok := p.fieldVals[de]
	if !ok || val == "" || len(subs) == 0 {
		return val, ok && val != ""
	}
	if len(subs) != 1 || p.spec == nil {
		return "", false
	}
	n, err := strconv.Atoi(subs[0])
	if err != nil || n < 1 {
		return "", false
	}
	ranges := p.spec.Fields[de].Wire.Subfields.Parts
	if n > len(ranges) {
		return "", false
	}
	r := ranges[n-1]
	if r.From < 1 || r.To < r.From || r.To > len(val) {
		return "", false
	}
	return val[r.From-1 : r.To], true
}

// zoneOf resolves the timezone setting. Init has already refused one that does not
// resolve, so a failure here falls back to the machine's zone.
func zoneOf(name string) *time.Location {
	loc, err := simmacro.Location(name)
	if err != nil {
		return time.Local
	}
	return loc
}

// deterministicClockEpoch is the fixed reference instant DeterministicClock
// offsets by Seed. The date itself carries no meaning; it was chosen only to
// read as a plausible instant rather than the Unix epoch.
var deterministicClockEpoch = time.Date(2024, 1, 1, 0, 0, 0, 0, time.UTC)

// now is the instant $NOW and $RRN render, in the configured zone. It does not
// advance during a run when derived from the seed: a fixed instant, not a
// simulated clock, is what makes $NOW and the expiry-date arithmetic replay
// identically run over run.
func (g *Generator) now() time.Time {
	t := time.Now()
	switch {
	case g.clock != nil:
		t = g.clock()
	case g.cfg.DeterministicClock:
		t = deterministicClockEpoch.Add(simmacro.SeedOffset(g.cfg.Seed))
	}
	if g.loc != nil {
		return t.In(g.loc)
	}
	return t
}

// renderDeclared writes the current time in the layout a spec declares for a field. An
// expiry date (YYMM) is generated ExpiryMonths ahead, so that the card it belongs to has
// not expired: DE 14 is the expiry of the card, not the date of the message.
// ExpiredPercent of them are generated already expired instead.
func (g *Generator) renderDeclared(layout string) (string, bool) {
	t := g.now()
	if simmacro.IsExpiry(layout) {
		if g.cfg.ExpiredPercent > 0 && g.rand.IntN(100) < g.cfg.ExpiredPercent {
			// An expired card: one to ExpiryMonths months back, the window being at least one.
			back := 1 + g.rand.IntN(max(g.cfg.ExpiryMonths, 1))
			t = simmacro.MonthsAhead(t, -back)
		} else {
			t = simmacro.MonthsAhead(t, g.cfg.ExpiryMonths)
		}
	}
	return simmacro.Render(t, layout)
}
