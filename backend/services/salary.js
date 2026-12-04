// Salary in force on a given day (YYYY-MM-DD). Each revision stores the salary it replaced (oldSalary),
// so the earliest change after `date` tells what was in force before it; with no later change, emp.salary applies.
const salaryOn = (emp, date) => {
    const later = (emp.salaryRevisions || [])
        .filter(r => r.effectiveFrom > date)
        .sort((a, b) => (a.effectiveFrom > b.effectiveFrom ? 1 : -1));
    return later.length ? (parseFloat(later[0].oldSalary) || 0) : (parseFloat(emp.salary) || 0);
};

module.exports = { salaryOn };
