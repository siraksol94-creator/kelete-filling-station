// The weather forecast card on the Station Dashboard (decision 2026-12-07):
// hidden unless System Settings → "Show weather forecast" is on (show_weather,
// migration 20). Hidden, not removed — while hidden the card is not drawn, so
// the dashboard does not ask the weather service either.
// Pure; tested in tests/ux/weatherVisibility.test.js.
export function weatherShown(business) {
  const v = (business || {}).show_weather;
  return v === true || v === 1 || v === '1';
}
