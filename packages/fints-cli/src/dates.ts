/**
 * The same time one month earlier. Uses the last day of that month if it has less days.
 */
export function oneMonthBefore(date: Date): Date {
    const result = new Date(date);
    result.setMonth(result.getMonth() - 1);
    if (result.getDate() !== date.getDate()) {
        // The day does not exist, so JavaScript moved it to the next month.
        result.setDate(0);
    }
    return result;
}
