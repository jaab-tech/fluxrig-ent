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

package robotmixer

import (
	"fmt"
	"os"
	"strconv"
	"time"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// Defaults of Options. A zero field takes its default.
const (
	DefaultReplicas       = 1
	DefaultMaxAge         = 720 * time.Hour
	DefaultMaxBytes       = int64(1) << 30
	DefaultRequestTimeout = 5 * time.Second
	DefaultBucketRetry    = 10 * time.Second
	DefaultKeepAlive      = 15 * time.Second
	DefaultHistoryLimit   = 200
	DefaultEventBuffer    = 256
	// The catch-up waits longer than the seal interval of the trail
	// (record.seal_interval, 60s by default): a record that the live path
	// wrote is found only once it is sealed.
	DefaultCatchUpInterval = 5 * time.Minute
	DefaultCatchUpGrace    = 3 * time.Minute
)

// Environment variables that OptionsFromEnv reads.
const (
	EnvBucket          = "FLUXRIG_ROBOT_REPORTS_BUCKET"
	EnvReplicas        = "FLUXRIG_ROBOT_REPORTS_REPLICAS"
	EnvMaxAge          = "FLUXRIG_ROBOT_REPORTS_MAX_AGE"
	EnvMaxBytes        = "FLUXRIG_ROBOT_REPORTS_MAX_BYTES"
	EnvRequestTimeout  = "FLUXRIG_ROBOT_REQUEST_TIMEOUT"
	EnvBucketRetry     = "FLUXRIG_ROBOT_BUCKET_RETRY"
	EnvCatchUpInterval = "FLUXRIG_ROBOT_CATCHUP_INTERVAL"
	EnvCatchUpGrace    = "FLUXRIG_ROBOT_CATCHUP_GRACE"
)

// Options configure the Robot extension of the Mixer.
type Options struct {
	// Bucket is the object store that keeps the reports of the runs. It
	// must be the bucket that the runners name in reports_bucket.
	Bucket string
	// Replicas is how many copies of the bucket a cluster keeps.
	Replicas int
	// MaxAge removes a report after this time.
	MaxAge time.Duration
	// MaxBytes is the size of the bucket. When it is full, the oldest
	// reports are removed.
	MaxBytes int64
	// RequestTimeout is how long the Mixer waits for the reply of a runner.
	RequestTimeout time.Duration
	// BucketRetry is how long the Mixer waits before it tries again to
	// create the bucket.
	BucketRetry time.Duration
	// KeepAlive is the interval of the comment that keeps an event stream
	// open through a proxy.
	KeepAlive time.Duration
	// HistoryLimit is how many ended runs the history reads from the trail.
	HistoryLimit int
	// EventBuffer is how many run events a browser that falls behind can
	// have queued. When the buffer is full, the oldest event is lost.
	EventBuffer int
	// CatchUpInterval is how often the Mixer that writes the records asks
	// the runners for the runs that ended, and writes the record of each
	// one that the trail does not have. The first time is one CatchUpGrace
	// after the Mixer starts.
	CatchUpInterval time.Duration
	// CatchUpGrace is how long after its end a run is checked. It must be
	// longer than the seal interval of the trail, or a record that the
	// live path wrote is not found yet and is written twice.
	CatchUpGrace time.Duration
}

// OptionsFromEnv reads the options that an operator can change from the
// environment of the Mixer. A variable that is not set keeps the default.
func OptionsFromEnv() (Options, error) {
	var o Options
	o.Bucket = os.Getenv(EnvBucket)
	if v := os.Getenv(EnvReplicas); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil {
			return o, fmt.Errorf("robot: %s=%q is not a number", EnvReplicas, v)
		}
		o.Replicas = n
	}
	if v := os.Getenv(EnvMaxBytes); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			return o, fmt.Errorf("robot: %s=%q is not a number of bytes", EnvMaxBytes, v)
		}
		o.MaxBytes = n
	}
	for _, d := range []struct {
		env string
		dst *time.Duration
	}{
		{EnvMaxAge, &o.MaxAge}, {EnvRequestTimeout, &o.RequestTimeout}, {EnvBucketRetry, &o.BucketRetry},
		{EnvCatchUpInterval, &o.CatchUpInterval}, {EnvCatchUpGrace, &o.CatchUpGrace},
	} {
		v := os.Getenv(d.env)
		if v == "" {
			continue
		}
		t, err := time.ParseDuration(v)
		if err != nil {
			return o, fmt.Errorf("robot: %s=%q is not a duration", d.env, v)
		}
		*d.dst = t
	}
	return o, nil
}

// withDefaults fills the zero fields and checks the others.
func (o Options) withDefaults() (Options, error) {
	if o.Bucket == "" {
		o.Bucket = wire.DefaultReportsBucket
	}
	if o.Replicas == 0 {
		o.Replicas = DefaultReplicas
	}
	if o.MaxAge == 0 {
		o.MaxAge = DefaultMaxAge
	}
	if o.MaxBytes == 0 {
		o.MaxBytes = DefaultMaxBytes
	}
	if o.RequestTimeout == 0 {
		o.RequestTimeout = DefaultRequestTimeout
	}
	if o.BucketRetry == 0 {
		o.BucketRetry = DefaultBucketRetry
	}
	if o.KeepAlive == 0 {
		o.KeepAlive = DefaultKeepAlive
	}
	if o.HistoryLimit == 0 {
		o.HistoryLimit = DefaultHistoryLimit
	}
	if o.EventBuffer == 0 {
		o.EventBuffer = DefaultEventBuffer
	}
	if o.CatchUpInterval == 0 {
		o.CatchUpInterval = DefaultCatchUpInterval
	}
	if o.CatchUpGrace == 0 {
		o.CatchUpGrace = DefaultCatchUpGrace
	}
	switch {
	case o.Replicas < 1:
		return o, fmt.Errorf("robot: the bucket replicas must be 1 or more, not %d", o.Replicas)
	case o.MaxAge < 0, o.MaxBytes < 0, o.RequestTimeout < 0, o.BucketRetry < 0, o.KeepAlive < 0,
		o.CatchUpInterval < 0, o.CatchUpGrace < 0:
		return o, fmt.Errorf("robot: a duration or a size of the options is negative")
	case o.HistoryLimit < 0, o.EventBuffer < 0:
		return o, fmt.Errorf("robot: the history limit and the event buffer must be 1 or more")
	}
	return o, nil
}
