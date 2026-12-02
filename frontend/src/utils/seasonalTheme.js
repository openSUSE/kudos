// Copyright © 2025–present Lubos Kocman and openSUSE contributors
// SPDX-License-Identifier: Apache-2.0

// ❄️ The site theme follows the season: winter from 1 November to the end of
// February, the purple dark theme for the rest of the year. Users cannot
// pick a theme.
export function seasonalTheme(date = new Date()) {
  const month = date.getMonth(); // 0 = January … 11 = December
  return month >= 10 || month <= 1 ? "winter" : "dark";
}
