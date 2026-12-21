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
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

// A commit is named by its hash only: no branch, no tag, nothing git could
// read as an option.
var commitHash = regexp.MustCompile(`^[0-9a-f]{7,40}$`)

// ErrNotOnTrunk is the refusal of a commit that the trunk does not contain.
var ErrNotOnTrunk = errors.New("the commit is not on the trunk")

type git struct {
	timeout time.Duration
}

func (g git) run(ctx context.Context, dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, g.timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	if err := cmd.Run(); err != nil {
		return "", &gitError{args: args, err: err, stderr: strings.TrimSpace(stderr.String())}
	}
	return strings.TrimSpace(out.String()), nil
}

type gitError struct {
	args   []string
	err    error
	stderr string
}

func (e *gitError) Error() string {
	return fmt.Sprintf("git %s: %v: %s", strings.Join(e.args, " "), e.err, e.stderr)
}

func (e *gitError) Unwrap() error { return e.err }

// exitCode is the exit code of a git command that ran and failed, or -1.
func exitCode(err error) int {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode()
	}
	return -1
}

// prepare makes sure the clone exists and has the trunk as the remote has it.
func (g git) prepare(ctx context.Context, r Repo) error {
	if _, err := os.Stat(r.Dir); errors.Is(err, os.ErrNotExist) {
		if _, err := g.run(ctx, "", "clone", "--no-checkout", "--", r.URL, r.Dir); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	_, err := g.run(ctx, r.Dir, "fetch", "--prune", "origin", "+refs/heads/"+r.Trunk+":refs/remotes/origin/"+r.Trunk)
	return err
}

// onTrunk resolves commit to its full hash and refuses it unless the trunk
// contains it.
func (g git) onTrunk(ctx context.Context, r Repo, commit string) (string, error) {
	if !commitHash.MatchString(commit) {
		return "", fmt.Errorf("commit %q is not a hex hash of 7 to 40 characters", commit)
	}
	full, err := g.run(ctx, r.Dir, "rev-parse", "--verify", "--quiet", commit+"^{commit}")
	if err != nil {
		return "", fmt.Errorf("%w: %s is not in the clone of %s", ErrNotOnTrunk, commit, r.URL)
	}
	_, err = g.run(ctx, r.Dir, "merge-base", "--is-ancestor", full, "refs/remotes/origin/"+r.Trunk)
	if exitCode(err) == 1 {
		return "", fmt.Errorf("%w: %s is not on %s", ErrNotOnTrunk, full, r.Trunk)
	}
	if err != nil {
		return "", err
	}
	return full, nil
}

// checkout puts commit in a new worktree at path.
func (g git) checkout(ctx context.Context, r Repo, path, commit string) error {
	_, err := g.run(ctx, r.Dir, "worktree", "add", "--detach", "--", path, commit)
	return err
}

// release removes the worktree at path.
func (g git) release(ctx context.Context, r Repo, path string) error {
	_, err := g.run(ctx, r.Dir, "worktree", "remove", "--force", "--", path)
	return err
}
