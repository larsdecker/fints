import { oneMonthBefore } from "../dates";

test.each([
    [new Date(2026, 0, 15, 10, 30), new Date(2025, 11, 15, 10, 30)],
    [new Date(2026, 2, 31), new Date(2026, 1, 28)],
    [new Date(2024, 2, 31), new Date(2024, 1, 29)],
    [new Date(2026, 11, 31), new Date(2026, 10, 30)],
])("the month before %s", (date, expected) => {
    const original = date.getTime();
    expect(oneMonthBefore(date)).toEqual(expected);
    expect(date.getTime()).toBe(original);
});
