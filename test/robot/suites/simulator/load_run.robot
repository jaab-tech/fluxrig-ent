# Copyright (c) 2026 JAAB Tech SAS, Uruguay
# SPDX-License-Identifier: BSL-1.1

*** Settings ***
Documentation     A load run end to end. sim_load starts sim_source, the observer and
...               sim_responder with a run id, stops them when the duration passes,
...               collects each one's report, and publishes the closing event on the
...               run's subject in the Mixer's audit trail, where it is sealed. The
...               suite reads the sealed event back through the Mixer API and checks
...               the counts of every target and the chain.
Resource          %{FLUXRIG_DIR}/test/robot/resources/common.resource
Resource          ./simulator.resource
Library           fluxrigLibrary
Library           Collections
Library           OperatingSystem
Library           Process
Suite Setup       Initialize Load Run Suite    ${CURDIR}
Suite Teardown    Teardown Simulator Suite

*** Variables ***
# Every port below is moved by FLUXRIG_TEST_PORT_OFFSET (the engine's lib/ports.py).
${PORT_OFFSET}    %{FLUXRIG_TEST_PORT_OFFSET=0}
${MIXER_PORT}     ${{ str(18080 + int($PORT_OFFSET)) }}
${RUN_ID}         robot-run-1
${RUN_SUBJECT}    flux.record.test.sim-node-01.robot-run-1
${API}            http://127.0.0.1:${MIXER_PORT}/api/v1

*** Test Cases ***
A Load Run Seals Its Evidence With The Counts Of Every Target
    [Documentation]    One run of 6s at 50 TPS. The closing event must be sealed, name the
    ...    run, say every target reported, and carry what each one counted.
    [Tags]    integration    load    evidence
    Start Simulator    gear=load
    # The run lasts 6s, then the targets report and the Mixer seals within a
    # second. Poll for the sealed event rather than sleeping a guess.
    ${closing}=    Wait Until Keyword Succeeds    60s    2s    Sealed Event    test.closing
    # The whole event goes to the log, so a failed check below shows what each
    # target reported.
    ${pretty}=    Evaluate    json.dumps($closing, indent=2, sort_keys=True)    modules=json
    Log    ${pretty}    console=True

    Should Be Equal    ${closing}[run_id]     ${RUN_ID}
    Should Be Equal    ${closing}[status]     complete
    # The smoke test case's criteria judge the run: each one measured, each one met.
    Should Be Equal    ${closing}[verdict]    pass
    Length Should Be    ${closing}[criteria]    5
    FOR    ${criterion}    IN    @{closing}[criteria]
        Should Be Equal    ${criterion}[result]    pass    ${criterion}[name] did not pass: ${criterion}
    END
    Dictionary Should Not Contain Key    ${closing}    missing
    Length Should Be    ${closing}[reports]    3

    # Every request the source sent reached the observer and the responder,
    # each counted once. Every request the observer saw is paired, expired or
    # still in flight when the run stopped, and every paired reply has a
    # round trip. The codes are those of the replies that came back.
    Should Be True    ${closing}[sent] > 0
    Should Be True    ${closing}[observed] == ${closing}[sent]
    Should Be True    ${closing}[received] == ${closing}[sent]
    Should Be True    ${closing}[matched] + ${closing}[expired] + ${closing}[in_flight] == ${closing}[observed]
    Should Be True    ${closing}[matched] > 0
    Should Be True    ${closing}[round_trip_count] == ${closing}[matched]
    Should Be True    ${closing}[codes][00] == ${closing}[matched]
    Should Be True    ${closing}[sent_tps] > 0
    # No io gear stamps the requests in this scenario, so the responder has no
    # receipt time to measure its service time from.
    Should Be True    ${closing}[service_count] == 0

    # The start of the run is sealed too, and the chain still verifies.
    Sealed Event    test.started
    Trail Verifies

*** Keywords ***
Initialize Load Run Suite
    [Arguments]    ${suite_path}
    Force Cleanup Environment
    ${wd}=    Setup Workspace    ${suite_path}    output_dir=${OUTPUT_DIR}
    Set Suite Variable    ${WORK_DIR}    ${wd}
    Seed Mixer Store With Reference Spec    ${WORK_DIR}/mixer
    Generate Cluster Key    work_dir=${WORK_DIR}/mixer
    # The Mixer signs seals with this key and trusts its public half.
    ${keygen}=    Run Process    %{FLUXRIG_BIN_DIR}/fluxrig    record    keygen    --out    ${WORK_DIR}/mixer/record.key
    Should Be Equal As Integers    ${keygen.rc}    0    ${keygen.stderr}
    Start Mixer    config_file=${suite_path}/configs/mixer/fluxrig-mixer-record.toml    work_dir=${WORK_DIR}/mixer    alias=mixer
    Wait For Healthy    port=${MIXER_PORT}    timeout=60
    Start Rack    config_file=${suite_path}/configs/rack/iso_rack.toml    work_dir=${WORK_DIR}/rack    mixer_home=${WORK_DIR}/mixer    alias=rack
    Wait For Rack Registration    mixer_port=${MIXER_PORT}    rack_name=sim-node-01    timeout=60
    Wait For Rack Active By Name    mixer_port=${MIXER_PORT}    rack_name=sim-node-01    timeout=60
    Import Scenario    mixer_port=${MIXER_PORT}    file_path=${suite_path}/scenario_load_run.yaml
    # A sim.start is not redelivered to a gear that has not subscribed yet, so
    # wait until the gears that take commands say they are listening.
    Wait Until Keyword Succeeds    60s    1s    Gears Are Listening

Gears Are Listening
    ${log}=    Get File    ${WORK_DIR}/rack/logs/fluxrig.log
    Should Contain    ${log}    run_id=${RUN_ID}
    Should Contain    ${log}    Subscribed to control plane for sim.start/stop/rate commands
    Should Contain    ${log}    Subscribed to control plane

Sealed Event
    [Documentation]    The sealed record of the given type on the run's subject.
    [Arguments]    ${type}
    ${resp}=    Run Process    curl    -s    -f    ${API}/records?subject\=${RUN_SUBJECT}
    Should Be Equal As Integers    ${resp.rc}    0    query failed: ${resp.stderr}
    # The type is substituted as text: a Robot variable is not visible inside
    # a Python generator expression.
    ${event}=    Evaluate
    ...    next((e['record'] for e in json.loads($resp.stdout).get('entries', []) if isinstance(e.get('record'), dict) and e['record'].get('type') == '${type}'), None)
    ...    modules=json
    Should Not Be Equal    ${event}    ${None}    no sealed ${type} on ${RUN_SUBJECT} yet
    RETURN    ${event}

Trail Verifies
    ${resp}=    Run Process    curl    -s    -f    -X    POST    ${API}/records/verify
    Should Be Equal As Integers    ${resp.rc}    0    the chain did not verify: ${resp.stdout}
    ${summary}=    Evaluate    json.loads($resp.stdout)    modules=json
    Should Be True    ${summary}[seals] > 0
