// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

// ❄️ Default theme follows the season: winter from 1 November to the end of
// February, dark for the rest of the year. A theme the user picked with the
// toggle (cookie / localStorage) always wins over this default.
export function defaultTheme(date = new Date()) {
  const month = date.getMonth(); // 0 = January … 11 = December
  return month >= 10 || month <= 1 ? "winter" : "dark";
}
