(function () {
    "use strict";

    var status = document.getElementById("globe-status");
    var canvas = document.getElementById("journey-globe");

    function showFallback() {
        status.textContent = "The globe is unavailable. You can still explore every journey in the list below.";
        status.hidden = false;
    }

    if (!window.maplibregl || typeof window.maplibregl.Map !== "function") {
        showFallback();
        return;
    }

    var journeys;
    try {
        journeys = JSON.parse(document.getElementById("journeys-data").textContent);
    } catch (error) {
        showFallback();
        console.error("Could not read journey data.", error);
        return;
    }

    try {
        var map = new window.maplibregl.Map({
            container: canvas,
            style: "https://tiles.openfreemap.org/styles/positron",
            center: [121, 24],
            zoom: 1.35,
            minZoom: 0.8,
            maxZoom: 6,
            attributionControl: false,
            cooperativeGestures: true
        });
        map.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), "top-right");
        map.addControl(new window.maplibregl.AttributionControl({
            compact: true,
            customAttribution: "Map data © OpenStreetMap contributors · OpenFreeMap"
        }), "bottom-right");
        map.on("error", function (event) {
            console.error("Journey globe error:", event.error);
            showFallback();
        });
        map.on("load", function () {
            map.setProjection({ type: "globe" });
            journeys.forEach(function (journey) {
                var card = document.getElementById("journey-" + journey.id);
                if (!card || !Array.isArray(journey.coordinates) || journey.coordinates.length !== 2) {
                    console.error("Invalid journey destination:", journey.id);
                    return;
                }
                var marker = document.createElement("a");
                marker.className = "journey-marker";
                marker.href = card.href;
                marker.setAttribute("aria-label", "Open " + journey.title + " journey");
                var label = document.createElement("span");
                label.textContent = journey.title;
                marker.appendChild(label);
                new window.maplibregl.Marker({ element: marker, anchor: "bottom" })
                    .setLngLat(journey.coordinates)
                    .addTo(map);
            });
        });
    } catch (error) {
        console.error("Could not initialize journey globe.", error);
        showFallback();
    }
}());
