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

package studio

import (
	"encoding/json"
	"net/http"
	"sort"
	"strconv"

	"github.com/jaab-tech/fluxrig/pkg/gears/native/iso8583/codec/sdl"
	"github.com/jaab-tech/fluxrig/pkg/viz/protodoc"
)

// SpecSemantics is everything a spec says about its messages and fields, for
// the traffic view: the same source as the protocol reference, as data.
type SpecSemantics struct {
	ID      string `json:"id"`
	Name    string `json:"name,omitempty"`
	Version string `json:"version"`
	// Hash is the full hash of the spec in the store.
	Hash string `json:"hash"`
	// CorrelateOn names the fields that pair a reply with its request.
	CorrelateOn []string                     `json:"correlate_on,omitempty"`
	Messages    map[string]MessageSemantics  `json:"messages"`
	Fields      map[string]FieldSemantics    `json:"fields"`
	ValueSets   map[string]ValueSetSemantics `json:"value_sets,omitempty"`
}

// MessageSemantics is one message of the catalog.
type MessageSemantics struct {
	Name    string `json:"name,omitempty"`
	Meaning string `json:"meaning,omitempty"`
	// Flow is request or response; PairsWith is the MTI of the other side.
	Flow      string `json:"flow,omitempty"`
	PairsWith string `json:"pairs_with,omitempty"`
	// Transitions are the messages that may follow this one.
	Transitions []string `json:"transitions,omitempty"`
	// Pairing says the same in words, as the reference writes it.
	Pairing string `json:"pairing,omitempty"`
	// Fields are the fields the spec names for this message, with their usage.
	Fields []MessageFieldSemantics `json:"fields,omitempty"`
}

// MessageFieldSemantics is the usage of one field in one message.
type MessageFieldSemantics struct {
	DE            int    `json:"de"`
	Name          string `json:"name,omitempty"`
	Usage         string `json:"usage,omitempty"`
	When          string `json:"when,omitempty"`
	ResponseValue string `json:"response_value,omitempty"`
}

// FieldSemantics is one data element.
type FieldSemantics struct {
	DE      int    `json:"de"`
	Name    string `json:"name,omitempty"`
	Alias   string `json:"alias,omitempty"`
	Meaning string `json:"meaning,omitempty"`
	Note    string `json:"note,omitempty"`
	// Format is the kind of value and, for a date or a time, its layout.
	Format      string `json:"format,omitempty"`
	Layout      string `json:"layout,omitempty"`
	Sensitivity string `json:"sensitivity,omitempty"`
	// Facts and Wire are the facts and the byte layout of the reference, as
	// label and value.
	Facts [][2]string `json:"facts,omitempty"`
	Wire  [][2]string `json:"wire,omitempty"`
	// Values is the value set of the field, where no message narrows it.
	Values *ValueSetSemantics `json:"values,omitempty"`
	// Rules are what the field is in each group of messages.
	Rules []RuleSemantics `json:"rules,omitempty"`
	// Parts are the parts of a divided field, keyed as the tap keys them.
	PartsLayout string          `json:"parts_layout,omitempty"`
	Parts       []PartSemantics `json:"parts,omitempty"`
}

// RuleSemantics is the field in some messages.
type RuleSemantics struct {
	MTIs          []string           `json:"mtis"`
	Usage         string             `json:"usage,omitempty"`
	When          string             `json:"when,omitempty"`
	ResponseValue string             `json:"response_value,omitempty"`
	Note          string             `json:"note,omitempty"`
	Values        *ValueSetSemantics `json:"values,omitempty"`
}

// PartSemantics is one part of a divided field.
type PartSemantics struct {
	Key     string             `json:"key"`
	Name    string             `json:"name,omitempty"`
	Alias   string             `json:"alias,omitempty"`
	Meaning string             `json:"meaning,omitempty"`
	Digits  string             `json:"digits,omitempty"`
	Values  *ValueSetSemantics `json:"values,omitempty"`
}

// ValueSetSemantics is a value domain. Closed says a value outside it is
// invalid; an open set only documents the values it lists.
type ValueSetSemantics struct {
	// Name is the declared set's own name; empty for a set written inline, or
	// "@messages" for the message catalog.
	Name   string          `json:"name,omitempty"`
	Closed bool            `json:"closed"`
	Values []ValueSemantic `json:"values"`
}

// ValueSemantic is one code and what it means.
type ValueSemantic struct {
	Code     string `json:"code"`
	Name     string `json:"name,omitempty"`
	Meaning  string `json:"meaning,omitempty"`
	Category string `json:"category,omitempty"`
}

// buildSemantics reads a spec into SpecSemantics. The labels, facts, byte
// layout and pairing prose come from the protocol reference, so both say the
// same; the rest comes from the spec itself.
func buildSemantics(spec *sdl.Spec, doc *protodoc.Document, hash string) *SpecSemantics {
	out := &SpecSemantics{
		ID: spec.ID, Name: spec.Name, Version: spec.Version, Hash: hash,
		CorrelateOn: spec.Messages.CorrelateOn,
		Messages:    map[string]MessageSemantics{},
		Fields:      map[string]FieldSemantics{},
		ValueSets:   map[string]ValueSetSemantics{},
	}
	set := func(ref string, inline *sdl.ValueSet) *ValueSetSemantics {
		if inline != nil && len(inline.Values) > 0 {
			return valueSet("", inline)
		}
		if ref == "@messages" {
			msgs := &ValueSetSemantics{Name: ref, Closed: true}
			for _, code := range sortedKeys(spec.Messages.Catalog) {
				m := spec.Messages.Catalog[code]
				msgs.Values = append(msgs.Values, ValueSemantic{Code: code, Name: m.Name, Meaning: m.Meaning})
			}
			return msgs
		}
		if s := spec.Enums[ref]; s != nil && len(s.Values) > 0 {
			return valueSet(ref, s)
		}
		return nil
	}
	for name, s := range spec.Enums {
		if vs := valueSet(name, s); vs != nil {
			out.ValueSets[name] = *vs
		}
	}

	pairing := map[string]string{}
	for _, mv := range doc.MessageViews {
		pairing[mv.MTI] = mv.Pairing
	}
	labels := map[int]string{}
	for _, fv := range doc.FieldViews {
		labels[fv.DE] = fv.Name
	}
	// The usage of each field in each message, from the spec's own rules, with
	// the condition of each: a field mandatory only when another has some value
	// is not missing from a message that does not meet the condition.
	rows := map[string][]MessageFieldSemantics{}
	des := make([]int, 0, len(spec.Fields))
	for de := range spec.Fields {
		des = append(des, de)
	}
	sort.Ints(des)
	for _, de := range des {
		f := spec.Fields[de]
		name := labels[de]
		if name == "" {
			name = f.Name
		}
		for _, r := range f.Messages {
			for _, code := range r.Codes() {
				rows[code] = append(rows[code], MessageFieldSemantics{DE: de, Name: name, Usage: r.Usage, When: r.When, ResponseValue: r.ResponseValue})
			}
		}
	}
	for code, m := range spec.Messages.Catalog {
		out.Messages[code] = MessageSemantics{
			Name: m.Name, Meaning: m.Meaning, Flow: m.Flow, PairsWith: m.PairsWith,
			Transitions: m.Transitions, Pairing: pairing[code], Fields: rows[code],
		}
	}

	views := map[int]protodoc.FieldView{}
	for _, fv := range doc.FieldViews {
		views[fv.DE] = fv
	}
	for de, f := range spec.Fields {
		fv := views[de]
		fs := FieldSemantics{
			DE: de, Name: fv.Name, Alias: f.Alias, Meaning: f.Meaning, Note: f.Note,
			Format: f.Format.Kind, Layout: f.Format.Layout, Sensitivity: f.Sensitivity,
			Facts: fv.Facts, Wire: fv.WireSummary,
			Values:      set(f.ValuesRef, f.ValidValues),
			PartsLayout: f.Subfields.Layout,
		}
		if fs.Name == "" {
			fs.Name = f.Name
		}
		for _, r := range f.Messages {
			fs.Rules = append(fs.Rules, RuleSemantics{
				MTIs: r.Codes(), Usage: r.Usage, When: r.When, ResponseValue: r.ResponseValue, Note: r.Note,
				Values: set(r.ValuesRef, r.ValidValues),
			})
		}
		for i, p := range f.Subfields.Parts {
			key := strconv.Itoa(i + 1)
			if f.Subfields.Layout == "tlv" {
				key = p.Tag
			}
			ps := PartSemantics{Key: key, Name: p.Name, Alias: p.Alias, Meaning: p.Meaning, Values: set(p.ValuesRef, p.ValidValues)}
			if fv.Parts != nil && i < len(fv.Parts.Rows) {
				ps.Digits = fv.Parts.Rows[i].Digits
			}
			fs.Parts = append(fs.Parts, ps)
		}
		out.Fields[strconv.Itoa(de)] = fs
	}
	return out
}

func valueSet(name string, s *sdl.ValueSet) *ValueSetSemantics {
	if s == nil || len(s.Values) == 0 {
		return nil
	}
	vs := &ValueSetSemantics{Name: name, Closed: s.Closed}
	for _, code := range sortedKeys(s.Values) {
		v := s.Values[code]
		vs.Values = append(vs.Values, ValueSemantic{Code: code, Name: v.Name, Meaning: v.Meaning, Category: v.Category})
	}
	return vs
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// Spec answers what the spec of a tap record says, by the hash the record
// carries (its first characters are enough). 404 when the store does not have
// the spec: the view then shows the fields by number.
func (t *Traffic) Spec(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	if len(hash) < 8 {
		http.Error(w, "give at least 8 characters of the spec's hash", http.StatusBadRequest)
		return
	}
	e := t.entry(hash)
	if e == nil || e.semantics == nil {
		http.Error(w, "the store has no spec with this hash", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	_ = json.NewEncoder(w).Encode(e.semantics)
}
