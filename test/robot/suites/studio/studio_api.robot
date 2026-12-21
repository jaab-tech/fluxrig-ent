# Copyright (c) 2026 JAAB Tech SAS, Uruguay
# SPDX-License-Identifier: BSL-1.1

*** Settings ***
Documentation     Studio's API, as a browser uses it, on fluxrig-mixer-ent with an API
...               token and one Rack. The page and its headers, the sign-in, the
...               session cookie, the header that every write made with a session
...               must carry, the traffic view opening and closing its tap, a
...               version retired through Studio, and the sign-out. rack-a runs a
...               sender and a receiver on an internal wire, and the traffic view
...               follows the input of the receiver.
Resource          %{FLUXRIG_DIR}/test/robot/resources/common.resource
Library           fluxrigLibrary
Library           ${CURDIR}/StudioLibrary.py
Library           Collections
Library           OperatingSystem
Suite Setup       Initialize Studio Suite    ${CURDIR}
Suite Teardown    Teardown Test Environment

*** Variables ***
# Every port below is moved by FLUXRIG_TEST_PORT_OFFSET (the engine's lib/ports.py).
${PORT_OFFSET}    %{FLUXRIG_TEST_PORT_OFFSET=0}
${MIXER_PORT}     ${{ str(8090 + int($PORT_OFFSET)) }}
${MIXER}          http://127.0.0.1:${MIXER_PORT}
# The token of configs/mixer/fluxrig-mixer.toml.
${TOKEN}          studio-suite-token
${SCENARIO}       studio_api
${WORK_DIR}       ${EMPTY}

*** Test Cases ***
Start The Deployment
    [Documentation]    One Mixer that serves Studio, one Rack, and the scenario active.
    Generate Cluster Key    work_dir=${WORK_DIR}/mixer
    Start Mixer    config_file=${SUITE_DIR}/configs/mixer/fluxrig-mixer.toml    work_dir=${WORK_DIR}/mixer    alias=mixer
    Wait For Healthy    port=${MIXER_PORT}
    Use Mixer    ${MIXER}    ${TOKEN}
    Start Rack    config_file=${SUITE_DIR}/configs/racks/rack_a.toml    work_dir=${WORK_DIR}/rack-a    mixer_home=${WORK_DIR}/mixer    alias=rack-a
    Wait Until Keyword Succeeds    60s    1s    Rack Should Be Active    rack-a
    Upload Scenario    ${SUITE_DIR}/scenarios/studio_api.yaml
    Call With Token    POST    /api/v1/scenarios/${SCENARIO}/v1.0.0/activate
    Wait Until Keyword Succeeds    60s    1s    Gear Should Run    receiver

The Page Takes No Credentials And Carries Its Security Headers
    [Documentation]    The page holds no data, so it opens before the sign-in. Its
    ...    headers keep it from loading anything from another origin and from
    ...    being framed. The address with no path leads to Studio.
    ${page}=    Call Without Credentials    GET    /studio/
    ${csp}=    Get From Dictionary    ${page.headers}    Content-Security-Policy
    Should Contain    ${csp}    default-src 'self'
    Should Contain    ${csp}    frame-ancestors 'none'
    Should Be Equal    ${page.headers}[X-Content-Type-Options]    nosniff
    Should Be Equal    ${page.headers}[Referrer-Policy]    no-referrer
    ${root}=    Call Without Credentials    GET    /    expect_status=302
    Should Be Equal    ${root.headers}[Location]    /studio/

Studio's API Refuses A Call With No Credentials
    Call Without Credentials    GET    /studio/api/runs    expect_status=401
    Call Without Credentials    GET    /studio/api/traffic/live?rack=rack-a&port=receiver.in    expect_status=401
    Call Without Credentials    GET    /api/v1/racks    expect_status=401

A Wrong Token Makes No Session
    ${cookie}=    Sign In    not-the-token    expect_status=401
    Should Be Equal    ${cookie}    ${None}    a refused sign-in set a session cookie
    ${status}=    Call With Session    GET    /api/v1/session
    Should Not Be True    ${status}[active]

The Token Makes A Session That Reads
    [Documentation]    The cookie is out of reach of the page's scripts and is not
    ...    sent by another site. It carries the session, not the token.
    ${cookie}=    Sign In    ${TOKEN}
    Should Not Be Equal    ${cookie}    ${None}    the sign-in set no session cookie
    Should Be True    ${cookie}[httponly]    the session cookie can be read by scripts
    Should Be Equal    ${cookie}[samesite]    Strict
    Should Be Equal    ${cookie}[path]    /
    ${value}=    Keep Session Cookie
    Should Not Be Equal    ${value}    ${TOKEN}    the cookie carries the token itself
    ${status}=    Call With Session    GET    /api/v1/session
    Should Be True    ${status}[active]
    Should Be Equal    ${status}[scope]    write
    Call With Session    GET    /api/v1/racks

A Write With The Session Needs The Studio Header
    [Documentation]    A page of another origin cannot set the header, so a write
    ...    without it is refused, and the gear goes on running.
    ${body}=    Create Dictionary    reason=from a page that is not Studio
    Call With Session    POST    /api/v1/racks/rack-a/gears/receiver/pause    ${body}    expect_status=403    studio_header=${False}
    ${state}=    Gear State    rack-a    receiver
    Should Be Equal    ${state}    running
    ${body}=    Create Dictionary    reason=paused from Studio
    Call With Session    POST    /api/v1/racks/rack-a/gears/receiver/pause    ${body}
    ${state}=    Gear State    rack-a    receiver
    Should Be Equal    ${state}    paused
    Call With Session    POST    /api/v1/racks/rack-a/gears/receiver/resume
    ${state}=    Gear State    rack-a    receiver
    Should Be Equal    ${state}    running

The Traffic View Opens A Tap And Closes It When The Browser Leaves
    [Documentation]    A write session opens the tap of the port it follows, as
    ...    one viewer, and receives its records. When the browser stops
    ...    following, Studio ends its part, and the tap, which nobody else
    ...    holds, closes.
    ${before}=    Open Tap Of    rack-a    receiver    in
    Should Be Equal    ${before}    ${None}    a tap was open before the view: ${before}
    Open Traffic Stream    view    rack=rack-a&port=receiver.in
    ${open}=    Wait Until Keyword Succeeds    10s    200ms    First Event    view    open
    Should Be True    ${open}[opens_taps]    the view did not open the tap: ${open}
    Should Be Equal    ${open}[ports]    ${{ ["receiver.in"] }}
    Should Be True    not $open['refused']    the Rack refused the tap: ${open}[refused]
    ${tap}=    Open Tap Of    rack-a    receiver    in
    Should Not Be Equal    ${tap}    ${None}    the view follows a port with no tap
    Should Be Equal As Integers    ${tap}[viewers]    1
    # The Rack names clear only when the tap is clear.
    Should Not Be True    $tap.get('clear', False)    a tap that did not ask for clear values is clear
    # The sender sends every 100 ms, so records arrive within seconds.
    ${record}=    Wait Until Keyword Succeeds    15s    200ms    First Event    view    record
    Should Be Equal    ${record}[gear]    receiver
    Should Be Equal    ${record}[port]    in
    Close Traffic Stream    view
    Wait Until Keyword Succeeds    15s    500ms    No Tap On    rack-a    receiver    in

A Version Is Retired And Restored Through Studio
    [Documentation]    Studio retires with the session and the header. The active
    ...    version cannot be retired, and a retired one cannot be activated.
    Upload Scenario    ${SUITE_DIR}/scenarios/studio_api_v1_1.yaml
    ${body}=    Create Dictionary    reason=not for this bench
    ${answer}=    Call With Session    POST    /api/v1/scenarios/${SCENARIO}/v1.1.0/retire    ${body}
    Should Be Equal    ${answer}[retired][reason]    not for this bench
    Call With Session    POST    /api/v1/scenarios/${SCENARIO}/v1.1.0/activate    expect_status=409
    Call With Session    POST    /api/v1/scenarios/${SCENARIO}/v1.0.0/retire    ${body}    expect_status=409
    Call With Session    DELETE    /api/v1/scenarios/${SCENARIO}/v1.1.0/retire
    Call With Session    POST    /api/v1/scenarios/${SCENARIO}/v1.1.0/activate

The Sign-out Ends The Session
    [Documentation]    A live session signs out with the header, like any other
    ...    write. After that, the old cookie opens nothing.
    ${old}=    Keep Session Cookie
    Call With Session    DELETE    /api/v1/session    expect_status=403    studio_header=${False}
    Call With Session    DELETE    /api/v1/session    expect_status=204
    ${status}=    Call With Cookie    GET    /api/v1/session    ${old}
    Should Not Be True    ${status}[active]
    Call With Cookie    GET    /api/v1/racks    ${old}    expect_status=401
    Call With Cookie    GET    /studio/api/runs    ${old}    expect_status=401

*** Keywords ***
Initialize Studio Suite
    [Arguments]    ${suite_path}
    Force Cleanup Environment
    ${wd}=    Setup Workspace    ${suite_path}    output_dir=${OUTPUT_DIR}
    Set Suite Variable    ${WORK_DIR}    ${wd}
    Set Suite Variable    ${SUITE_DIR}    ${suite_path}

Gear Should Run
    [Arguments]    ${gear}
    ${state}=    Gear State    rack-a    ${gear}
    Should Be Equal    ${state}    running

First Event
    [Arguments]    ${alias}    ${kind}
    ${events}=    Traffic Events    ${alias}    ${kind}
    Should Not Be Empty    ${events}    no ${kind} event yet
    RETURN    ${events}[0]

No Tap On
    [Arguments]    ${rack}    ${gear}    ${port}
    ${tap}=    Open Tap Of    ${rack}    ${gear}    ${port}
    Should Be Equal    ${tap}    ${None}    the tap is still open: ${tap}
