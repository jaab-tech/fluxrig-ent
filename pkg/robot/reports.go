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

package robot

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// objectFiler files reports in the object store bucket, each named by the
// SHA-256 of its content. A report the bucket already has is not sent again.
func objectFiler(js jetstream.JetStream, bucket string) Filer {
	return func(ctx context.Context, kind, path string) (string, error) {
		hash, err := sha256File(path)
		if err != nil {
			return "", err
		}
		store, err := js.ObjectStore(ctx, bucket)
		if err != nil {
			return "", fmt.Errorf("open the object store %s (the Mixer creates it): %w", bucket, err)
		}
		if _, err := store.GetInfo(ctx, hash); err == nil {
			return hash, nil
		} else if !errors.Is(err, jetstream.ErrObjectNotFound) {
			return "", err
		}
		f, err := os.Open(path)
		if err != nil {
			return "", err
		}
		defer f.Close()
		meta := jetstream.ObjectMeta{
			Name:        hash,
			Description: kind,
			Headers: nats.Header{
				wire.HeaderContentType: []string{wire.ContentType(path)},
				wire.HeaderReportKind:  []string{kind},
			},
		}
		if _, err := store.Put(ctx, meta, f); err != nil {
			return "", fmt.Errorf("file %s in %s: %w", kind, bucket, err)
		}
		return hash, nil
	}
}

func sha256File(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
