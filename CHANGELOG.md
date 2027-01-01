<!-- Copyright (c) 2026 JAAB Tech SAS, Uruguay All Rights Reserved -->

# Changelog

## [v0.5.1] - 2027-01-01

### Changed

- **Built for fluxrig v0.22.0.** The Mixer behind Studio searches the stored
  taps with far less memory and more than one search at a time, and the
  typed API client names the two new settings: `retry_wait` of a wire and
  `telemetry.trace_sample_ratio`. The screens do not change.

## [v0.5.0] - 2026-12-31

### Added

- **The controls of the audit trail in Studio.** Audit has a Controls page:
  what the trail does for each control of the FINOS Common Cloud Controls
  that concerns it, and who is responsible for it. Evaluate verifies the
  chain and shows what holds and what is missing, and Download saves the
  result as CALM control evaluation decorators. The trail records each
  evaluation.

### Changed

- **Studio reads the protocol of a socket from its CALM interface.** The
  engine now writes the CALM document for CALM 1.4, where the protocol is
  on an interface of a node and not on the relationship. The topology
  page shows the protocol of the socket interface that a relationship
  names (TCP, TLS or mTLS), and still reads a document that has it on the
  relationship.

## [v0.4.2] - 2026-12-29

### Added

- **A changed example needs a new version.** `examples/versions.lock`
  records the version and the hash of each example scenario and of the
  showcase spec and scenario, and a test fails when an example changes and
  its version does not. A store refuses other bytes under a version it
  already holds.

### Fixed

- **`simulation_demo` changed under its old version.** It moved to the
  reference spec v3.1.2 in v0.4.0 and changed in v0.3.0, and kept 1.0.0.
  A store that held an earlier 1.0.0 refused it with 409. It is now 1.0.1.

## [v0.4.1] - 2026-12-23

### Added

- **Studio names each screen on the collapsed rail.** With the rail
  collapsed, each icon shows its name and what its screen shows beside the
  rail, at once, on hover and on keyboard focus. Expanded, the row carries
  the name and its title keeps the longer hint.

### Changed

- **The README points to the live demo.** It links demo.fluxrig.org, where
  Studio runs on a live scenario, and the showcase tutorial.

## [v0.4.0] - 2026-12-23

### Added

- **`sim_responder` applies the spec's responder rules.** A configuration
  that writes no `rules` now uses the rules the spec declares under its
  responder section, as it already used the spec's defaults. On the reference
  spec that is a decline over the limit (51) and for an expired card (54).
  Rules in the configuration, even an empty list, replace the spec's as a
  whole, because the first rule that holds wins.
- **Studio shows its version and the fluxrig version.** The header names
  Studio's own release and the release of fluxrig that the Mixer runs, for
  example `v0.3.1 · fluxrig v0.19.1`. The pointer shows each whole version
  with the commits of every part. The build stamps Studio's release from the
  `VERSION` file; a build that does not names Studio by its commit.
- **A binary built on Studio can add to it.** Studio's source takes a list of
  plug-ins at build time (`STUDIO_PLUGINS`, see `studio/src/plugins`): a
  plug-in adds sections to the rail with their pages, and actions under the
  raw frame of a traffic record and on a spec version. The ent build has
  none. `studio.Options.Web` serves such a build instead of the embedded one,
  with the same headers and the same version and session meta elements.
  `studio.SemanticsOf` and `studio.NameRecord` name a record's fields from
  a spec the way the traffic view does.

### Fixed

- **`sim_source` decides a conditional field by its rule.** A field whose
  rule for the message type carries a `when` was always generated, so the
  reference spec's stripe reads carried chip data that the spec forbids. The
  generator now generates the other fields first, then applies the first rule
  of each conditional field whose condition holds on them, as the codec's
  validation does. A condition can read a positional part, such as
  `field(22.1)`, at the place the spec gives it.
- **`sim_source` draws from a choice written as a list.** A `choose:` of
  `value`, `weight` and `note` entries generated nothing, so the reference
  spec's 0100 went out with no card number, which it makes mandatory. One
  entry is now drawn by weight, and an entry with no weight counts as 1.
- **`sim_source` writes binary values.** `$HEX(...)` is a value written as
  hex, such as chip data for DE 55. The message carries its bytes, as a
  decoded binary field does, so it crosses the bus. The reference spec writes
  one example of chip data where its rules require it.
- **`sim_source` draws every value of a weighted set.** A `choose:` from a
  value set with `weights` counted a value the weights do not list as 0 in the
  total and as 1 in the draw. The values sorted after a weighted one were never
  drawn. Each unlisted value now counts as 1 in both.

### Changed

- **The examples and the tests name the reference spec
  `iso8583-v87-ascii:v3.1.2`,** the version whose DE 55 reads EMV data as
  BER-TLV. It needs fluxrig v0.20.0, which ships it.

## [v0.3.1] - 2026-12-22

### Fixed

- **`studio-load` keeps its session against a Mixer that marks the cookie
  Secure.** With `api.session_cookie_secure = "always"`, every request after
  the sign-in went without the session when the tool reached the Mixer by a
  name that is not a loopback address. The tool now sends the cookie back over
  the scheme it came by.
- **The tests of the published repository pass on their own.** The tests of
  `sim_source` and `sim_responder` read example files of the engine. The
  published repository now checks out the public engine at the version that
  `go.mod` requires.

## [v0.3.0] - 2026-12-21

### Added

- **`fluxrig-mixer-ent` serves fluxrig Studio**, a web interface to one
  deployment, released here for the first time. The Mixer serves it at
  `/studio/`, on the port of its API, from files inside the binary. Each
  screen reads the Mixer's API, and each change is a call to the same API
  that the CLI uses. You sign in with the API token of the Mixer
  (`api.auth_token`), and the Mixer answers with a session cookie. A session
  can be read only, and then Studio shows no control that writes. The
  screens:
  - Topology: the Racks and the gears of the active scenario, with the live
    state of each and the rate of each port and wire. A gear opens a panel
    with its configuration, its spec and its metrics. A writer pauses,
    resumes or restarts a gear, and injects a message into it. A Rack can be
    approved, suspended or removed, given a log level, or shut down.
  - Traffic: the messages that cross the ports of one Rack or of every Rack,
    live and stored, each with its fields named by its spec, and one message
    by its ID on a page of its own.
  - Taps: the taps open on each Rack, who holds them, and the records the
    Mixer stores of them.
  - Scenarios and Specs: the versions of each, a diff between two versions,
    the document, the protocol reference of a spec, an editor with the
    checks of the Mixer, and the retirement of a version. A scenario version
    is activated from its page.
  - Runs: start a run of a test case, follow its rates, and open its result
    with each criterion, its threshold and the value measured.
  - Logs with their counts and a live tail, the Store and the Registry by
    name, the Audit trail with a check of the whole chain, and the Mixer with
    its configuration and the Mixers of a cluster.

  The entries below name what each screen does. `make studio-preview` builds
  a Mixer with Studio and starts it with two Racks and the example scenario
  `payment_switch_two_regions`.
- **Studio has a Taps page.** It lists the taps open on each active Rack:
  TAP or REC, how many viewers hold it, until when, masked or clear, how
  long its records are kept, and how many the Mixer stores, since when and
  their size. A port whose tap closed is listed while its records remain. A
  writer closes the part the viewers hold of a tap, after a confirmation
  that says the scenario part and the stored records stay. The Traffic page
  links to it.

- **A writer pauses, resumes and restarts a gear from the topology.** The
  panel of a gear says whether it runs or is paused, who changed that, when
  and why, and how many times it started again. A paused gear is drawn with
  a dashed box and a PAUSED mark. Each action asks first, says what happens
  to the messages that wait and to what the gear keeps in memory, and takes
  a reason for the audit trail. It needs fluxrig with
  `GET /api/v1/racks/{rack}/gears`.

- **A writer injects a message into a gear.** The dialog takes the payload
  in hex or as text, or the fields as JSON, and an input port of the gear.
  The answer names the message by its flux ID, with a link to its log lines.
  A refusal keeps the dialog open with the reason.

- **Versions of scenarios and specs can be retired and restored.** A
  retired version stays in the store, with a mark that says who retired it,
  when and why. A retired scenario version cannot be activated, and the
  version that runs cannot be retired. The lists hide a scenario or a spec
  whose every version is retired, and a "Show retired" box shows them.

- **The Rack panel sets the log level and shuts the Rack down.** The level
  holds until the Rack starts again. A shutdown asks first and says that
  Studio cannot start the Rack again.

- **The traffic view shows what the Mixer stores for the watched ports.**
  The "Load earlier messages" button gives the count of stored records. A
  bar chart under the live histogram draws them by interval, from the oldest
  record to now, and a bar loads the messages of its interval. It needs
  fluxrig with `GET /api/v1/taps/records/histogram`.

- **Each traffic view is a viewer of the taps it opens.** Studio names the
  stream when it opens and renews a tap, and ends its own part when the
  browser stops following. The tap stays open while another viewer holds
  it. The tooltip of a TAP mark gives the number of viewers. It needs
  fluxrig with the `viewer` of a tap.

- **The Audit screen is a page, like the Registry.** The records of the
  trail are one table that sorts by any column and groups by action, who,
  outcome or what it is on. The time range, the kind, the source, the
  action, the search, the order and the record selected live in the
  address. A record shows all it holds in a panel beside the table. The
  address of a record of an earlier Studio, `/audit/<seq>`, opens its row.

- **The traffic view follows every Rack at once.** The Traffic screen has
  an "Every Rack" page (`/studio/traffic`) that lists the gears and ports of
  each active Rack. The ports chosen there, on any Rack, arrive in one list,
  each named with its Rack, and the list can be grouped by Rack. A switch on
  the page moves between every Rack and one, keeping the ports chosen. The
  live and stored routes take a port as `rack/gear.port` when the query names
  no Rack.

- **A read session says so in the header of Studio.** A "Read only" badge
  shows next to the name. Under the pointer it tells that the session
  changes nothing, and what a session from the API token of the installation
  does besides. A write session shows no badge.

- **A scenario page draws the topology of any version.** A switch on the
  page shows the document or its topology, with the layout of the Topology
  screen. The version does not need to be active, and the drawing says that
  it shows the design only, with no Rack state, rates or taps. The address
  keeps the choice (`view=topology`). It needs fluxrig with
  `GET /api/v1/scenarios/{name}/{tag}/calm`.

- **Studio has a page for the specs, as it has for the scenarios.** The
  Specs section lists each spec in the store once, with its highest version,
  its title and its protocol: protocol specs, translations and lookup data.
  The page of a spec lists its versions, highest first, and shows the
  document of one of them, what changed from another, and the protocol
  reference that the Mixer renders from it. The references of two versions
  compare too, in their Markdown form, with long lines wrapped. A writer edits the whole
  document. The Mixer checks it while it is typed, with the rules of the
  upload (fluxrig `POST /api/v1/specs/validate`), and marks each finding on
  its line. Saving files a new version: Studio proposes the next free one
  and writes it in `spec.version`. Lookup data declares no name or version,
  so it is filed under the name of the page and the version typed. A
  scenario keeps the version it names until a gear names the new one.
- **Traffic has its own entry in the Studio menu.** Its sidebar lists each
  Rack with its state and the ports it taps now. For each port it says
  whether the scenario keeps it, whether somebody watches it, and whether
  it is clear or masked. A Rack opens its traffic view, and "Watch the
  tapped ports" opens it on those ports. A box opens one message by its
  fluxID. The topology still opens the traffic of a gear. Closing the
  traffic view now goes back to this sidebar.
- **Studio keeps the records of the taps it opens, and shows the taps of
  the scenario.** When the Mixer stores tap records, the traffic view offers
  "Keep the records" for 15m, 1h, 8h or 24h, within the Mixer's
  `tap.store.max_keep`, and sends the keep when it opens the taps. A link
  carries it as `keep`. A port whose tap only the scenario declares is marked
  REC, not TAP: the Mixer stores its records, and no message arrives live
  until a viewer opens a tap. The panel of the gear and the title of the mark
  say how long the records are kept, and that a viewer cannot shorten that.
- **A message opens on a page of its own, at `/studio/id/<fluxID>`.** "Open
  in a new tab" on a message of the traffic view shows it over the whole
  window, with the messages it pairs with. The id alone finds it: the page
  shows at once what the tab that opened it holds, and adds what the Mixer's
  store keeps of the message, from every port that saw it on any Rack. "Seen
  at" switches between them. `GET /studio/api/traffic/message?id=` gives
  them as JSON. In the logs, the `flux_id` of a line links to the page of its
  message.
- **The message view shows the whole fluxMSG.** The path lists each hop by
  gear and port, with its time and the time since the hop before. The
  envelope shows every field of the fluxMSG by its CBOR key, in CBOR
  diagnostic notation, and a clear tap adds its CBOR bytes. A line under it
  links to the fields, which show the same data decoded by the spec. A masked
  envelope leaves out the data and the raw payload. The raw frame is a
  section that starts closed and gives its size. The time between two hops
  is measured to the nanosecond and written in ns, µs, ms or s. The fluxMSG
  folds, and its line gives the hops and the bytes. Each section
  (fields, metadata, payload, raw frame, path, envelope, CBOR bytes) has a
  Pretty switch between its formatted view and a plain one-line form, and a
  Copy button that takes what the section shows. "Copy" beside the title
  takes the whole record as JSON. Copy also works over plain HTTP. The page
  of a message prints on A4 in the light theme, with every section open and
  without the controls of the screen. The page names what the message
  came from, on paper too: the Rack, the scenario version that ran when the
  Rack saw it (with a fluxrig engine that stamps it on the record), and the
  spec id, version and hash. A positional field shows where its parts
  sit: each part gives its positions, and the value of the field is cut at
  the part boundaries, each piece under its part number. Every Studio page prints in the light
  theme. In the traffic view, "Ports to watch" and the filters fold. Folded,
  each says in a line what is watched or which filters are on, and the
  browser remembers it. A click on a column header of the message table
  sorts the list by it, and a second click turns the order round. The
  Order menu follows the headers. Above the list, a histogram shows the
  messages received in each second of the last two minutes, with the last
  second, the peak and the total. It counts every arrival, including the
  ones the list no longer keeps or the filters hide. The source gear and the
  flags show beside the trace. Beside the list, the message stays in view and fits the
  sheet, so none of it is out of reach.
- **The traffic view loads the stored messages.** When the Mixer stores tap
  records, the view shows the latest 50 stored messages of the ports as it
  opens, so it is not empty while a port waits for its next message. A
  message that also arrives live shows once. "Load earlier messages" reads the messages the Mixer stores for the
  ports watched, seen before the oldest message shown, 200 at a time, and
  shows them with their fields named and their replies paired, beside the
  live ones. Studio reads them through the Mixer's API with the session of
  the browser, so a read session gets masked messages only, and a read of
  clear messages is in the audit trail. `GET /studio/api/traffic/stored`
  gives them as JSON.
- **The Mixer panel shows the stored tap records.** "Tap records" lists
  what the Mixer stores by Rack and port: the records, their size, and when
  the oldest and the newest were seen, with a link to the traffic of the
  port. A write session removes the records of one port, or every stored
  record, after it confirms. The audit trail records each removal.
- **`sim_responder` answers many requests at the same time.** Each response
  waits for its delay on its own, so requests that arrive together are
  answered after one delay each, not one after the other. `concurrency`
  bounds the responses that wait at the same time (default 64). When all
  are waiting, the next request waits for a free one. `concurrency: 1`
  answers one request at a time, in order. `delay_jitter` adds a uniform
  random offset between minus and plus its value to the delay of each
  response, base or rule. `seed` repeats the jitter too. Each response
  names its request in `RefFluxID`. Drain sends the responses already
  waiting. Stop drops them.
- **The topology can fill the canvas.** Next to "Left to right" and "Top
  down", "Fill the canvas" lays the scenario out four ways and shows the one
  that shows largest in the canvas: each direction alone, the Racks under
  each other with their gears left to right, or the Racks side by side with
  their gears top down, lined up level rather than in steps. The topology
  opens with "Fill the canvas". A resize of the canvas picks again without a
  new layout. An edge that leaves a Rack laid
  out on its own is still drawn as one line, from its port to its port, and
  crosses the side of the Rack that faces the way the Racks run, without
  going round it.
- **"Rates" is now the "Message rates" switch.** It writes in each gear the
  messages a second it received and emitted over its latest batch, and it
  shows whether it is on.
- **The Mixer node shows the state of the Mixer.** Its panel on the canvas
  shows what the Mixer section shows, from the same component: health,
  version, scenario, Racks in step and online, the audit counters, the log
  counts and the store of the last hour, with a link to the section. The
  totals of the last hour are read again every 30 seconds, in both places;
  before, they were read once, when the panel opened.
- **A sheet over the canvas no longer shows the edge of the panel behind it.**
  The resize handle of the topology panel stood over the traffic view and
  the other sheets, and a drag on it resized the hidden panel.
- **The topology toolbar no longer covers the drawing.** Beside a sidebar,
  the toolbar wraps to more rows, and the canvas keeps room for all of them.
- **Each button of Studio says what it does under the pointer.** The screens
  of the rail, the layout, zoom and theme buttons, the guide, Legend and Sign
  out each carry a short explanation.
- **Studio shows which ports have an open tap.** The counts of a gear are
  always live, but the messages of a port only while a tap is open on it. A
  gear with a tapped port carries a TAP mark on the canvas, the tapped port
  carries a ring, and the traffic view marks the port, with whether the tap
  shows clear values and until when. For a read session, which cannot open a
  tap, a port with none cannot be chosen in the traffic view, a port already
  chosen gets a warning instead of a silent wait, and the panel points to the
  tapped ports. Studio reads the open taps of each Rack every
  15 seconds.
- **The logs view filters, orders and pages on the Mixer.** The window is
  the last 15 minutes, 1, 3, 12 or 24 hours, or a range picked by date and
  time. The severity pills, with their counts, filter by exact level, one or
  several. Several sources can be read together. The search, a message ID, a
  trace ID and `attribute=value` filters go to the Mixer, so they cover the
  whole window and not only the lines read. An attribute of an open line adds
  its own filter. The lines come newest or oldest first, by source, or most
  severe first, one page at a time, and the page count comes from the counts
  of the window. Every filter is in the address. The live tail follows the
  same sources and levels.
- **A sheet can take the whole width.** "Full width" puts the sheet over the
  sidebar and the canvas, for long lines such as the logs. The choice is kept.
- **Studio links to the fluxrig documentation and to a guide.** The header
  has a Docs link to fluxrig.org, in a new tab. The binary that serves Studio
  can name a guide page of its own origin with `studio.Options.GuideURL`, and
  the text of its link with `GuideLabel` (default `Guide`). Studio shows it in
  the header, so a visitor finds the page again after leaving it. A guide URL
  of another origin, or a label with no URL, is refused at start.
- **`fluxrig-ent` is also the Robot runner (preview).** With `rack.kind =
  "robot-runner"`, the node enrolls like a Rack, gets no scenario, and runs
  the Robot suites of its catalog (`$FLUXRIG_ROBOT_CATALOG`) at a commit the
  trunk contains, on request on `flux.robot.ctrl.<runner>`. Each run checks
  its commit out in a worktree of its own and runs the suite's `make` target
  in its own process group and port offset. It publishes its progress on
  `flux.robot.run.<runner>.<run>` and ends with a record of the commit, the hashes
  of the binaries, the outcome and what else ran. A load or chaos suite runs
  alone. A chaos suite needs the Toxiproxy. A stop runs the suite's teardown.
- **`fluxrig-mixer-ent` starts and follows the Robot runs (preview).** The
  routes under `/robot/api/` list the runners and their suites, start and stop runs,
  stream the events of a run as server-sent events, and serve the reports of
  a run from the object store `fluxrig_robot_reports`, in a sandbox. The
  audit trail gets the start, the stop and the end of each run, and the
  history of the runs comes from it. The end of a run goes on core NATS. The
  runner keeps it for `settings.ended_keep`, and the Mixer that holds the
  write lease writes the record of each end that the trail does not have,
  also after a restart. The options are `FLUXRIG_ROBOT_*` variables of the
  Mixer, listed in `pkg/robot/README.md`.

- **Studio shows every Mixer of a cluster.** When Mixers share the
  write lease, the Mixer node on the canvas has a line for each one. The line
  marks the Mixer that holds the lease, the Mixer that answers this Studio,
  and a Mixer that stopped reporting. The panel of the Mixer node lists them
  and warns when no Mixer holds the lease. A Mixer that runs alone shows no
  cluster.
- **Studio asks for a reload when the Mixer runs another version.** The
  page carries the version of the binary that served it
  (`<meta name="fluxrig-version">`). Studio compares it with `/health` on
  each poll, for example after an upgrade, or behind a balancer while the
  Mixers are upgraded one at a time. The notice gives the release of each
  version, and the whole version, with the commits of a development build,
  under the pointer.
- **Studio shows the traffic of a port as it passes.** "Watch traffic"
  on a gear or on one of its ports opens a sheet with the messages that cross
  the ports chosen on one Rack, live. A link names each port as `gear.port`
  (`port`, repeated). A link that names a gear (`gear`) watches every port of
  it. Each message shows its ID, the time it was made, its trace, the gears it
  passed and its metadata. On a gear that reads a spec, each field is named
  from the spec in the store, with the name of its value where the spec
  declares a value set. Values the spec
  marks sensitive are masked, and a raw frame that carries one is withheld,
  unless the tap asks for clear values and the Rack allows them
  (`rack.tap.allow_clear`). A reply shows beside its request, with the round
  trip the Rack measured. Studio opens and renews the taps through the
  Mixer's API while the sheet is open (`GET /studio/api/traffic/live`). A
  read session follows the taps that are open and opens none. It gets masked
  records only: while a writer has a clear tap open on a port, a reader of
  that port gets no records from it, and the sheet says why. On a gear with
  no spec, nothing tells which values are sensitive, so the payload shows
  only when the tap is clear.
  `studio.Options.ReadersSeeClear` lets a binary show clear records to
  readers, for synthetic data shown on purpose.
- **Studio adapts to a read session.** A session that can only read
  sees no Runs and no Audit, no editor, no activation, no Rack action, no
  Mixer configuration and no Wasm catalog. The Mixer refuses all of them to a
  reader. The live log tail stays open to it. No setting of
  `fluxrig-mixer-ent` starts a read session: an extension that checks the
  identity of a user in its own way starts one, through the Mixer's
  extension interface.
- **`studio.Extension(studio.Options)` serves Studio from any
  binary.** `Options.SignInURL` names a sign-in page of the Mixer's own
  origin. The sign-in screen then sends the browser there and does not ask
  for the API token.
- **The token sign-in screen says more.** It names where the token comes
  from (`api.auth_token` in the configuration of the Mixer). It warns when the
  page is not on HTTPS and its host is not the local machine. When the Mixer
  refuses a sign-in because there were too many attempts, it says how long
  to wait, from `Retry-After`.
- **An example of the public showcase** in `examples/showcase/`: the spec
  and the scenario that demo.fluxrig.org runs. Each new Bitcoin transaction
  is an ISO 8583 settlement instruction, priced in US dollars, and
  `sim_responder` approves it up to a single-payment limit. The switch and
  the issuer run on two Racks, and the Mixer keeps a masked copy of the
  messages of the three codecs for an hour. A test runs the
  scenario's mapping, the codec and the responder together on sample
  transactions.

### Changed

- **Built with `nats-server` v2.15.4**, as the engine is. It fixes the
  recovery of the JetStream file store and of consumer state, and checks
  subscription permissions as filters.
- **Studio shows the reason of a refusal that comes as JSON.** A route
  that answers `{"code": ..., "error": ...}` now shows its error text, where
  Studio showed only the status.

- **The charts of Studio name their vertical axis.** The top of the axis is
  a round number with its unit, such as 50 /s, and the axis marks its middle.

- **A payload hidden for want of a spec says what to do.** The message
  names the gear, says why the Rack sends no byte of it, and gives the two
  ways to read it: a port of a gear that decodes it with a spec, or a tap
  with clear values where the Rack allows them. The port picker says what
  TAP and REC mark, and a writer reads that watching a port opens a tap.

- **Every screen of Studio is a page with the same parts.** Scenarios, Specs,
  Runs, Logs, Store and Traffic open in the sheet over the canvas, like the
  Registry, the Audit and the Mixer, and no section has a sidebar. Each page
  has a header with its title, its actions and the screens it sits in, a row
  of filters with the count they let through, and, for a list, a table that
  sorts and groups with the row selected shown in a panel beside it. The
  filters, the order and the row selected live in the address. An item names
  the screens above it in the header, in place of the buttons that led back.
  The lines and the live logs pick their sources in the page. Closing an item
  goes to the page of its section, and closing a section goes to the canvas.

- **The panel on the right of the Topology screen starts collapsed.** Studio
  opens with the canvas at its full width. The panel opens when you click a
  box, a port or a wire, or the strip on the edge. The browser no longer
  keeps the panel open or collapsed from one visit to the next.

- **"Live updates" replaces "Pause" in the traffic view.** Turned off, the
  list holds still, and a button counts the messages that arrived since:
  "Show 3 new messages" adds them and keeps the list still. Turned on, the
  list takes each message as it arrives.
- **The spec of a message links to its reference.** In the message view,
  the spec and its version open the protocol reference of the spec that the
  gear uses now.
- **The examples and the suites use the reference spec `v3.1.1`.** It shows
  DE 14 (the expiry date) in the clear. The PAN and the track data stay
  masked.

### Fixed

- **The tabs and the theme button of the protocol reference work in Studio.**
  The frame that shows the reference ran no scripts, so "Data elements",
  "Help", "The spec" and the theme button did nothing. The frame now runs
  the document's own script in an opaque origin, which cannot use the
  session or reach the Studio page.
- **The audit trail counters of the Mixer panel load sooner.** Studio read
  the six counters one after another, so the section showed a spinner for
  the time of six reads of the metrics. It now reads them together and waits
  for the slowest.
- **A renewal of a tap no longer changes its settings.** Studio sends
  `clear` and `keep` when it opens a tap, and the ttl alone when it renews
  one, so the renewal of one viewer does not undo a change by another viewer.
- **A `sim_responder` rule on a part of a field reads that part.** A rule
  such as `when: "field(3.1) == '01'"` compared the whole field, so it loaded
  without an error and never matched. The responder now reads the part under
  the alias that the decoding codec gives it, or under
  `iso8583.field.<de>.<part>`. A part the message does not carry matches
  nothing. Give the part an `alias` in the spec, so the decoding codec stores
  it.

## [v0.2.2] - 2026-12-14

### Changed

- **Built with Go 1.27.5**, the version the engine now requires. The engine
  also moves to Bento v1.23.0 and DuckDB 2.0.1.

### Fixed

- **Built with Go 1.26.12, `golang.org/x/net` v0.64.0 and `go-openapi/swag`
  v0.27.1**, the same security updates as the engine. `govulncheck` finds
  nothing.

## [v0.2.1] - 2026-12-08

### Changed

- **`sim_load` refuses the run-level `warmup` and `report`.** It read them and
  applied neither. A scenario that sets them is refused at import, as any key a
  gear does not declare. The run's report is its closing event, on the out port
  and in the audit trail.

## [v0.2.0] - 2026-12-07

### Added

- **`sim_load`** (experimental). It runs a load test across `sim_source`,
  `sim_responder` and observer gears, stops it in phases, judges it by the
  criteria of its test case (`pass`, `fail`, `inconclusive` or
  `not_evaluated`), and seals the evidence in the engine's audit trail.
- `sim_source` and `sim_responder` report each run.

### Changed

- Pinned to fluxrig v0.17.0 and its reference spec `v3.1.0`, so
  `sim_responder` echoes DE 41.
- `sim_source` applies the rate that `sim.start` carries.

### Fixed

- Built with `golang.org/x/net` v0.62.0 and `klauspost/compress` v1.20.2
  (GO-2026-6866, GO-2026-6860, GO-2026-6865).

### Security

- A run report is kept only from the Rack its target is declared on, so each
  target names its `rack`. This holds with a NATS user for each Rack: the
  engine's embedded NATS has none.

## [v0.1.7] - 2026-11-23

### Changed

- Built and tested against fluxrig v0.16.0, and the release pins the engine to
  that version. The unit tests, the e2e suite (4 of 4) and the Robot suites
  (25 of 25) pass on it. In fluxrig v0.16.0 a Coat Check daemon sends the
  timeouts that it lost before, and that event does not mean that no reply
  came. Upgrade all the Racks that use the same Coat Check bucket in one
  maintenance window. Read its notes before you upgrade.

### Fixed

- Built with Go 1.26.11, which fixes GO-2026-6859 in `net/http`: with
  `MaxBytesReader`, an HTTP/1 handler that reads the request body while it
  writes the response header can crash the server.

## [v0.1.6] - 2026-11-21

### Fixed

- Built and tested against fluxrig v0.15.1, and the release pins the engine to
  that version. In fluxrig v0.15.0 the Mixer dropped the push of the active
  scenario that follows an enrollment: a Rack that restarted ran its saved
  copy, and a Rack that was down during an activation did not get the
  scenario when it came back. v0.15.1 fixes it and adds
  `enrollment.push_timeout`. The unit tests, the e2e suite (4 of 4) and the
  Robot suites (25 of 25) pass on it.

## [v0.1.5] - 2026-11-21

### Changed

- Built and tested against fluxrig v0.15.0, and the release pins the engine to
  that version. The unit tests, the e2e suite (4 of 4) and the Robot suites
  (25 of 25) pass on it. fluxrig v0.15.0 runs Mixer high availability on an
  external NATS, and the Mixer and every Rack must run the same version. Read
  its notes before you upgrade.

## [v0.1.4] - 2026-11-01

### Changed

- Built and tested against fluxrig v0.14.0, and the release pins the engine to
  that version. The unit tests, the e2e suite (4 of 4) and the Robot suites
  (25 of 25) pass on it. fluxrig v0.14.0 refuses a gear option that the gear
  does not declare, adds durable connection events, and refuses a Wasm module
  from the catalog with no valid signature. Read its notes before you upgrade.

## [v0.1.3] - 2026-10-25

### Security

- **Built with Go 1.26.10 and `golang.org/x/net` v0.60.0.** The build used Go
  1.26.4 and `x/net` v0.59.0. `govulncheck` reports no reachable vulnerability
  now. The engine release fluxrig v0.13.1 makes the same change, and it closed
  23 reachable vulnerabilities there, 18 in the Go standard library and 5 in
  `x/net`. A binary built from an earlier release, or one you build with an
  older Go, still carries them.

### Changed

- Built and tested against fluxrig v0.13.1, and the release pins the engine
  to that version. The unit tests, the e2e suite (4 of 4) and the Robot
  suites (25 of 25) pass on it. fluxrig v0.13.1 pushes the active scenario to
  a Rack that an operator approves, bounds the dead letter publish and the
  approval push with timeouts, and moves the build to Go 1.26.10. Read its
  notes before you upgrade.

## [v0.1.2] - 2026-10-20

### Changed

- The examples, the e2e scenarios and the Robot suites reference the engine's
  ISO 8583 reference spec as `iso8583-v87-ascii:v3.0.0`. fluxrig v0.13.0 gives
  that spec a standard bitmap and the new version: a scenario that names
  `iso8583-v87-ascii:v2.2.0` keeps the old layout, so change the reference
  and upload the new spec to the Mixer.
- Built and tested against fluxrig v0.13.0, and the release pins the engine
  to that version. The unit tests, the e2e suite (4 of 4) and the Robot
  suite (25 of 25) pass on it. Read the fluxrig v0.13.0 notes before you
  upgrade: the registry moved to the bus, and the Mixer refuses to start
  without `api.auth_token`.
- The test configurations follow the engine's fail-fast validation, which
  refuses a stray or misspelled key and a duration that does not parse.

## [v0.1.1] - 2026-09-28

### Added

- `sim_source`/`sim_responder`: `deterministic_clock` (default `false`,
  unchanged behavior). When set, `$NOW` derives from the seed instead of
  the wall clock, so seeded output stays reproducible run to run.
- `sim_responder`: `seed` (default `0`, unchanged behavior), seeding its
  RNG the same way `sim_source.seed` already does; `sim.reset` now
  reseeds it too.

### Fixed

- `sim_source`/`sim_responder`: field selection, macro expansion and
  override lookups that iterate a Go map (`selectMTI`, the Set-override
  loop, the Default/Rules loops, `macroENUM`) now sort keys first, so
  output under an identical seed no longer varies run to run.
- `sim_source`: a data race between `Start` writing `g.emit` and the
  generation goroutine reading it unlocked; the value is now snapshotted
  before the goroutine starts.
- `sim_source`: `calculateInterval` only rejected `tps <= 0`; a `NaN` or
  extreme TPS from `sim.rate` (parsed with `strconv.ParseFloat`, which
  accepts `"nan"`/`"inf"` without error) reached `time.NewTicker`/`.Reset`
  and panicked. Guarded at every parse site and clamped in
  `calculateInterval` itself.
- `sim_source`: the control loop never stopped on its own cancellation
  signal (`ctrlCancel` was declared but never assigned), and a second
  `Start` could race a second control loop against the first. Wired to a
  real `context.CancelFunc`, with re-entrant `Start` guarded.
- `sim_source`: `sim.start`/`sim.reset` began a new generation loop
  without waiting for the previous one to actually exit, so both could
  emit briefly at once. The old loop is now waited on before the new one
  starts.
- `sim_source`: `resolveFieldMap`/`expandMacro` silently accepted a
  mistyped field key or unknown macro. Now validated the same way
  `sim_responder` already validates its own config.
- `license.File.Verify` panicked on a nil receiver (latent; no call site
  passes one today, guarded anyway).

Pairs with fluxrig v0.12.0.

## [v0.1.0] - 2026-09-24

### Added
- `sim_source`: deterministic ISO8583 traffic generator, spec-driven
  synthesis, `$PAN`/`$STAN`/`$RRN`/`$SEQ`/`$RAND`/`$UUID`/`$NOW`/`$ENUM`/`$INVALID`/`$AUTH`
  macros, constant/ramp rate shapes (poisson and spike fail fast as roadmap),
  `on_load`/`on_control` triggers (`on_schedule` fails fast as roadmap),
  runtime `sim.start`/`sim.stop`/`sim.rate`/`sim.reset` control commands, kept live
  across any number of stops and restarts. It is a logic gear: it resolves a
  message's fields from the spec and emits a fields-only fluxMsg, and never packs
  or parses ISO8583 wire bytes itself. Reading each generated message's reply and
  scoring it against what the request should produce is `sim_validator`, a
  roadmap companion gear.
  A `timezone` setting (local, GMT or a zone name) chooses the clock that `$NOW` and
  `$RRN` render in both gears.
  A date or a time is written in the layout the spec declares for its field, and an
  expiry date (DE 14, `YYMM`) is generated `expiry_months` ahead (24 by default) so the
  card it belongs to has not expired.
  `expired_percent` makes a share of them already expired, drawn from the seed, for
  scenarios that exercise the decline for an expired card.
- `sim_responder`: authorizer simulator with spec-derived response MTIs,
  conditional decline rules with per-rule delay override, echo semantics.
- `fluxrig-ent` and `fluxrig-mixer-ent`: the engine's Rack and Mixer with these
  gears registered, built here with `make build`. The engine's own binaries do not
  contain them, and its repository does not name this module.
- Two kinds of test for the gears, both against the enterprise binaries and both
  covering only the enterprise gears. `make test-e2e` runs four shell tests that start
  a real Mixer and Rack: the gear catalog of the enterprise Mixer against the
  open-source one, `sim_source` generating traffic, `sim_responder` answering
  requests over a socket, and the Mixer's `sim.start` and `sim.stop` reaching a
  `sim_source` that was running before the Rack rejoined the Mixer. `make test-robot` runs 25 Robot tests that check the gears in
  detail, on the engine's Robot runner.
- `LICENSE`: Business Source License 1.1, no Additional Use Grant. Reading the
  source and any non-production use (development, testing, evaluation) is
  free. Production use, including offering the Licensed Work to third parties
  as a product, a service, or a hosted offering, needs a separate commercial
  licence. Each release converts to Apache License 2.0 four years after it
  ships.
- A signed licence file, checked once at startup by `fluxrig-mixer-ent` only (a
  Rack cannot run without enrolling to a Mixer, so checking there covers both).
  `FLUXRIG_LICENSE_FILE` names its path; unset, a Mixer looks for
  `fluxrig-license.json` next to where it runs. No file, an unverifiable one, or
  one whose window does not cover the running build logs a warning naming the
  affected gears (`sim_source`, `sim_responder`) as running in evaluation mode
  and points to `https://fluxrig.org/docs/enterprise/licensing`; it never blocks
  startup. Replacing the file takes effect on the Mixer's next restart.

Pairs with fluxrig v0.11.0.
