# TBB NOVA measurements in Maiki

This is a read-only HTTP adapter. It needs a site-specific JSON feed from TBB or an installer gateway. The example fields below describe the Maiki interface. No vendor URL, login flow or register addresses have been verified. The NOVA app login page cannot be used as the feed.

1. Confirm the property ID, the NOVA station ID, inverter and logger models, firmware, and the site wiring. Obtain a read-only API contract and redacted response or have the installer expose a local snapshot from the documented meter interface. Confirm that the endpoint allows a request every 15 seconds. Run one collecting server instance per database.
2. Configure MAIKI_NOVA_SITES in the server environment (server/.env for local dev only). Replace the property and station IDs. Use HTTPS or loopback HTTP. An optional token field is sent as a bearer token. Keep it in the server secret store. Restart the API.
3. Open Energy on the mapped property. Compare same-time values against NOVA and the individual meters during normal operation. Verify kW vs W, charging vs discharging, grid direction, and whether a reading covers the entire site or just one phase or inverter. Record the actual upload interval. A dashboard refresh cannot speed up the logger.

Example environment line for an installer service on the same host

    MAIKI_NOVA_SITES={"prop_example":{"url":"http://127.0.0.1:9080/snapshot","siteId":"A","paths":{"solarKw":"pv.watts"},"scale":{"solarKw":0.001}}}

Example snapshot, with a fresh device timestamp required at runtime

    {"siteId":"A","at":"2026-12-21T11:00:00+03:00","pv":{"watts":2450},"batteryKw":-0.3,"socPct":62,"gridKw":1.2,"generatorKw":0,"inverterKw":2.1,"loadKw":3.3,"heatPumpKw":0.8}

Use paths for dot-separated JSON keys including siteId and at. at accepts ISO with timezone or Unix seconds/milliseconds. All channels must represent the same acquisition time. Never stamp cached readings with the fetch time. Use numeric values, omit unavailable channels or send null. scale multiplies each mapped value. Positive grid means import, positive battery means discharge, positive inverter means AC output. Use a negative scale to reverse a signed channel. Solar, generator, heat pumps and total load are nonnegative kW. State of charge is 0 to 100 percent. Avoid double counting inverter output and downstream heat pumps. A shared AC input cannot distinguish mains from generator without source identification. Heat pumps need separate metering.

The API collects every 15 seconds even when the tab is closed. The portal receives energy updates and polls as a fallback. A wrong station, malformed sample or connection failure hides readings. Samples expire after two minutes. Demo history, alerts, inferred loads, reports and controls are excluded for mapped properties. The server retains measurements and alarm changes for 30 days, partitioned by property and station ID. The tab displays the last hour and 20 latest alarm changes. Monitoring runs only while the API and gateway are up. Gaps are never filled. Use one server instance to avoid duplicate polling.

Optional boolean gridUp and inverterFault fields enable mains and fault alarms. Use paths to map these fields. A missing signal means unknown. A zero grid reading alone does not establish an outage. Set lowBatteryPct per site (default 20). The in-app log shows reported alarms at each change. An alarm disappearing because a signal dropped out is not proof of recovery. No external alerts or equipment commands are sent.
 Unmapped production and clean installations show a disconnected state. Other development properties retain simulation.

Run node server/test/test_nova.js for the local fixture and API checks. A passing fixture does not establish accuracy at the property.
