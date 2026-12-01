(function () {
    "use strict";

    var status = document.getElementById("globe-status");
    var selection = document.getElementById("journey-selection");
    var buttons = document.querySelectorAll(".journey-list__button");
    var journeys;
    var map;

    function showStatus(message) {
        status.textContent = message;
        status.hidden = false;
    }

    try {
        journeys = JSON.parse(document.getElementById("journeys-data").textContent);
    } catch (error) {
        console.error("Could not read journey data.", error);
        showStatus("Journey data could not be loaded. The Taiwan details link is still available in the list.");
        return;
    }

    function selectJourney(id, point) {
        var journey = journeys.find(function (item) { return item.id === id; });
        if (!journey) return;

        selection.replaceChildren();
        var heading = document.createElement("h2");
        heading.textContent = journey.title;
        selection.appendChild(heading);
        var note = document.createElement("p");
        note.textContent = "Dates and trip details have not been added.";
        selection.appendChild(note);
        var listLink = document.querySelector('[data-journey-id="' + id + '"] + .journey-list__link');
        if (listLink) {
            var link = listLink.cloneNode(true);
            link.textContent = "View example details →";
            selection.appendChild(link);
        }
        buttons.forEach(function (button) {
            button.setAttribute("aria-pressed", String(button.dataset.journeyId === id));
        });
        if (map) {
            map.flyTo({ center: point || journey.points[0], zoom: 2.5, essential: false });
        }
    }

    buttons.forEach(function (button) {
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", function () { selectJourney(button.dataset.journeyId); });
    });

    if (!window.maplibregl || typeof window.maplibregl.Map !== "function") {
        showStatus("The globe could not load. Select a journey from the list below.");
        return;
    }

    try {
        map = new window.maplibregl.Map({
            container: "journey-globe",
            style: "https://tiles.openfreemap.org/styles/positron",
            center: [15, 30],
            zoom: 1.25,
            minZoom: 0.8,
            maxZoom: 12,
            projection: { type: "globe" },
            attributionControl: false,
            renderWorldCopies: false,
            cooperativeGestures: true
        });
        map.addControl(new window.maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
        map.addControl(new window.maplibregl.AttributionControl({
            compact: true,
            customAttribution: "Map data © OpenStreetMap contributors · OpenFreeMap"
        }), "bottom-right");
        map.on("error", function (event) {
            console.error("Journey globe error:", event.error);
            showStatus("The globe is having trouble loading map data. Select a journey from the list below.");
        });
        map.on("load", function () {
            map.setProjection({ type: "globe" });
            var features = [];
            journeys.forEach(function (journey) {
                journey.points.forEach(function (point) {
                    features.push({
                        type: "Feature",
                        properties: { id: journey.id, title: journey.title },
                        geometry: { type: "Point", coordinates: point }
                    });
                });
            });
            map.addSource("journeys", { type: "geojson", data: { type: "FeatureCollection", features: features } });
            map.addLayer({
                id: "journey-halo", type: "circle", source: "journeys",
                paint: { "circle-radius": 13, "circle-color": "#0065bd", "circle-opacity": 0.24, "circle-blur": 0.7 }
            });
            map.addLayer({
                id: "journey-points", type: "circle", source: "journeys",
                paint: { "circle-radius": 6, "circle-color": "#0065bd", "circle-stroke-width": 1.5, "circle-stroke-color": "#f8fbfa" }
            });
            map.on("click", "journey-points", function (event) {
                var feature = event.features[0];
                selectJourney(feature.properties.id, feature.geometry.coordinates);
            });
            map.on("mouseenter", "journey-points", function () { map.getCanvas().style.cursor = "pointer"; });
            map.on("mouseleave", "journey-points", function () { map.getCanvas().style.cursor = ""; });
        });
    } catch (error) {
        console.error("Could not initialize journey globe.", error);
        showStatus("The globe could not start. Select a journey from the list below.");
    }
}());
