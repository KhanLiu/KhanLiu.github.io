(function () {
    "use strict";
    var status = document.getElementById("map-status");
    var svg = document.getElementById("world-map");

    function showError(message, error) {
        console.error(message, error);
        status.textContent = "The world map could not load. Open a journey from the list below.";
        status.hidden = false;
    }

    if (!window.d3 || !window.topojson) {
        showError("World map libraries could not load.");
        return;
    }

    var journeys;
    try {
        journeys = JSON.parse(document.getElementById("journeys-data").textContent);
    } catch (error) {
        showError("Journey data could not be read.", error);
        return;
    }

    var projection = window.d3.geoEqualEarth().fitExtent([[24, 24], [1076, 536]], { type: "Sphere" });
    var path = window.d3.geoPath(projection);
    var map = window.d3.select(svg);
    map.append("path").datum({ type: "Sphere" }).attr("class", "world-map__ocean").attr("d", path);

    fetch("https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json")
        .then(function (response) {
            if (!response.ok) throw new Error("Map data request failed: " + response.status);
            return response.json();
        })
        .then(function (world) {
            var countries = window.topojson.feature(world, world.objects.countries);
            map.append("path").datum(countries).attr("class", "world-map__land").attr("d", path);
            journeys.forEach(function (journey) {
                journey.points.forEach(function (point) {
                    var coordinates = projection(point);
                    var link = map.append("a")
                        .attr("href", svg.dataset.detailUrl + "?trip=" + encodeURIComponent(journey.id))
                        .attr("aria-label", "Open " + journey.title + " journey");
                    link.append("title").text(journey.title);
                    link.append("circle").attr("class", "world-map__point")
                        .attr("cx", coordinates[0]).attr("cy", coordinates[1]).attr("r", 5);
                });
            });
        })
        .catch(function (error) { showError("World map data could not load.", error); });
}());
