// Copyright (c) 2026 JAAB Tech SAS, Uruguay
// SPDX-License-Identifier: BSL-1.1

package sim_source

import (
	"sort"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A draw from a value set with weights counts every value the weights do not
// list as 1. The weight of the one listed value is relative to that.
func TestAWeightedDrawReachesEveryValueOfTheSet(t *testing.T) {
	spec, meta, content := loadTestSpec(t)
	gen := NewGeneratorFromContent(content, spec, meta, Config{Seed: 7}, &mockIDGenerator{})

	name, n := "", 0
	for k, set := range spec.Enums {
		if len(set.Values) > n || (len(set.Values) == n && k < name) {
			name, n = k, len(set.Values)
		}
	}
	require.GreaterOrEqual(t, n, 3, "the test spec needs a value set of three values or more")
	keys := make([]string, 0, n)
	for k := range spec.Enums[name].Values {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	heavy := keys[n/2] // values sort on both sides of it

	const draws, weight = 6000, 3
	seen := map[string]int{}
	for i := 0; i < draws; i++ {
		seen[gen.chooseFromEnum(name, map[string]int{heavy: weight})]++
	}
	for _, k := range keys {
		assert.Positive(t, seen[k], "%s %s was never drawn", name, k)
	}
	want := float64(draws) * weight / float64(n-1+weight)
	assert.InDelta(t, want, float64(seen[heavy]), want*0.15, "%s %s", name, heavy)
}
