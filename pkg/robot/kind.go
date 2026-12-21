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
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/jaab-tech/fluxrig/cmd/fluxrig/commands"
	"github.com/jaab-tech/fluxrig/pkg/registry"

	"github.com/jaab-tech/fluxrig-ent/pkg/robot/wire"
)

// EnvCatalog names the catalog file. Without it, the runner reads
// DefaultCatalogFile in the node's base.state_dir.
const (
	EnvCatalog         = "FLUXRIG_ROBOT_CATALOG"
	DefaultCatalogFile = "robot-catalog.yaml"
)

func init() {
	commands.RegisterKind(registry.KindRobotRunner, runSession)
}

// The runner of this process. Its runs outlive a session: a reconnect gives
// it the new bus, and Shutdown stops the runs when the process ends.
var (
	procMu     sync.Mutex
	procRunner *Runner
)

func catalogPath(s commands.KindSession) string {
	if p := os.Getenv(EnvCatalog); p != "" {
		return p
	}
	return filepath.Join(s.Config.Base.StateDir, DefaultCatalogFile)
}

// processRunner builds the runner at the first session. The catalog is read
// then: a change takes effect when the node restarts.
func processRunner(s commands.KindSession) (*Runner, error) {
	procMu.Lock()
	defer procMu.Unlock()
	if procRunner != nil {
		return procRunner, nil
	}
	cat, err := LoadCatalog(catalogPath(s))
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(cat.Settings.WorkDir, 0o750); err != nil {
		return nil, fmt.Errorf("create the work directory: %w", err)
	}
	procRunner = NewRunner(s.Name, cat, nil, s.Logger.With("component", "ROBOT"))
	return procRunner, nil
}

// runSession serves the control subject on the session's bus until the
// session ends.
func runSession(ctx context.Context, s commands.KindSession) error {
	r, err := processRunner(s)
	if err != nil {
		return err
	}
	conn, ok := s.Bus.Core().(*nats.Conn)
	if !ok || conn == nil {
		return errors.New("the bus has no core NATS connection")
	}
	r.SetPublisher(conn.Publish)
	defer r.SetPublisher(nil)
	js, err := jetstream.New(conn)
	if err != nil {
		return fmt.Errorf("JetStream on the bus: %w", err)
	}
	r.SetFiler(objectFiler(js, r.cat.Settings.ReportsBucket))
	defer r.SetFiler(nil)

	subject := wire.CtrlSubject(s.Name)
	sub, err := conn.Subscribe(subject, func(msg *nats.Msg) {
		reply := r.Handle(ctx, msg.Data)
		data, err := json.Marshal(reply)
		if err != nil {
			return
		}
		if err := msg.Respond(data); err != nil {
			r.log.Warn("Cannot answer a control request", "error", err)
		}
	})
	if err != nil {
		return fmt.Errorf("subscribe to %s: %w", subject, err)
	}
	r.log.Info("Robot runner listening", "subject", subject, "suites", len(r.cat.Suites))
	<-ctx.Done()
	_ = sub.Unsubscribe()
	return nil
}

// Shutdown stops the runs of this process and waits for their teardown. The
// binary calls it when the node ends.
func Shutdown() {
	procMu.Lock()
	r := procRunner
	procMu.Unlock()
	if r != nil {
		r.Close()
	}
}
