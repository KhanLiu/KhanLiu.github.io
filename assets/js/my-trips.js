(function () {
    "use strict";
    var status = document.getElementById("map-status");
    var svg = document.getElementById("world-map");
    var list = document.getElementById("journey-list");
    var statusLabels = { started: "Past / ongoing", upcoming: "Upcoming", undated: "Date unknown" };
    var journeys;

    function showError(message, error) {
        console.error(message, error);
        status.textContent = message;
        status.hidden = false;
    }

    function parseDate(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
        var date = new Date(value + "T00:00:00Z");
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() : null;
    }

    function updateJourneys() {
        var now = new Date();
        var today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
        var invalid = 0;
        journeys.forEach(function (journey, index) {
            var start = parseDate(journey.start_date);
            var end = parseDate(journey.end_date);
            var hasDates = journey.start_date != null || journey.end_date != null;
            var valid = start !== null && end !== null && start <= end;
            if (hasDates && !valid) invalid++;
            journey._order = index;
            journey._start = valid ? start : 0;
            journey._distance = !valid ? Infinity : today < start ? start - today : today > end ? today - end : 0;
            journey._status = !valid ? "undated" : today < start ? "upcoming" : "started";
            journey._dateLabel = valid ? journey.start_date.replace(/-/g, ".") + " – " +
                journey.end_date.replace(/-/g, ".") : "";
        });

        var sorted = journeys.slice().sort(function (a, b) {
            return a._distance - b._distance || b._start - a._start || a._order - b._order;
        });
        var items = Array.from(list.children);
        sorted.forEach(function (journey) {
            var item = items.find(function (element) { return element.dataset.journeyId === journey.id; });
            if (!item) return;
            var link = item.querySelector("a");
            var meta = link.querySelector(".journey-list__meta");
            if (!meta) {
                meta = document.createElement("span");
                meta.className = "journey-list__meta";
                link.appendChild(meta);
            }
            meta.textContent = journey._dateLabel ?
                journey._dateLabel + " · " + statusLabels[journey._status] : statusLabels[journey._status];
            list.appendChild(item);
        });
        Array.from(svg.querySelectorAll("a[data-journey-id]")).forEach(function (link) {
            var journey = journeys.find(function (item) { return item.id === link.dataset.journeyId; });
            if (!journey) return;
            var label = journey.title + " · " + (journey._dateLabel ? journey._dateLabel + " · " : "") +
                statusLabels[journey._status];
            link.setAttribute("aria-label", "Open " + label);
            link.querySelector("title").textContent = label;
            link.querySelector("circle").setAttribute("class", "world-map__point world-map__point--" + journey._status);
        });
        if (invalid) {
            showError(invalid + " journey(s) have invalid dates. Check _data/journeys.yml.");
        }

        var nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        window.setTimeout(updateJourneys, nextDay.getTime() - now.getTime() + 100);
    }

    try {
        journeys = JSON.parse(document.getElementById("journeys-data").textContent);
    } catch (error) {
        showError("Journey data could not be read.", error);
        return;
    }

    updateJourneys();

    if (!window.d3 || !window.topojson) {
        showError("The world map could not load. Open a journey from the list below.");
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
                    var label = journey.title + " · " + (journey._dateLabel ? journey._dateLabel + " · " : "") +
                        statusLabels[journey._status];
                    var link = map.append("a")
                        .attr("href", svg.dataset.detailUrl + "?trip=" + encodeURIComponent(journey.id))
                        .attr("data-journey-id", journey.id)
                        .attr("aria-label", "Open " + label);
                    link.append("title").text(label);
                    link.append("circle").attr("class", "world-map__point world-map__point--" + journey._status)
                        .attr("cx", coordinates[0]).attr("cy", coordinates[1]).attr("r", 5);
                });
            });
        })
        .catch(function (error) { showError("The world map could not load. Open a journey from the list below.", error); });
}());
