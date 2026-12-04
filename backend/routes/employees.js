const express = require('express');
const router = express.Router();
const dbService = require('../services/supabase-db');

router.get('/', async (req, res) => {
    try {
        const [employees, revisions] = await Promise.all([dbService.getAllEmployees(), dbService.getAllSalaryRevisions()]);
        res.json(employees.map(e => ({ ...e, salaryRevisions: revisions.filter(r => String(r.employeeId) === String(e.id)) })));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Adds an increment to the salary from effectiveFrom onward. Earlier months keep the old salary.
router.post('/:id/salary-increase', async (req, res) => {
    const amount = parseFloat(req.body.amount);
    const effectiveFrom = req.body.effectiveFrom; // YYYY-MM-DD
    if (!(amount > 0)) return res.status(400).json({ error: 'Increase amount must be greater than 0' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom || '')) return res.status(400).json({ error: 'Effective date is required' });
    try {
        const emp = await dbService.getEmployeeById(req.params.id);
        const revisions = await dbService.getAllSalaryRevisions();
        if (revisions.some(r => String(r.employeeId) === String(emp.id) && r.effectiveFrom === effectiveFrom)) {
            return res.status(400).json({ error: 'A salary change already exists on this date' });
        }
        const oldSalary = parseFloat(emp.salary) || 0;
        const newSalary = oldSalary + amount;
        const revision = await dbService.createSalaryRevision({ id: Date.now().toString(), employeeId: emp.id, effectiveFrom, oldSalary, newSalary, increaseAmount: amount });
        try {
            await dbService.updateEmployee(emp.id, { salary: newSalary });
        } catch (err) {
            await dbService.deleteSalaryRevision(revision.id); // keep history and salary in sync
            throw err;
        }
        res.json({ success: true, oldSalary, newSalary, effectiveFrom });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

router.post('/', async (req, res) => {
    try {
        const newEmployee = {
            id: Date.now().toString(),
            name: req.body.name,
            contact: req.body.contact,
            salary: req.body.salary,
            customId: req.body.customId || '', // Match frontend field
            designation: req.body.designation || '',
            password: req.body.password || '123456',
            normalHours: req.body.normalHours || 8.5,
            slabBaseHours: req.body.slabBaseHours || 6,
            employee_type: req.body.employee_type || 'daily_wage', // 'daily_wage' | 'fixed_salary'
            monthly_fare: parseFloat(req.body.monthly_fare) || 0,  // Monthly fare for fixed_salary supervisors
            restrictEarlyCheckIn: req.body.restrictEarlyCheckIn !== undefined ? Boolean(req.body.restrictEarlyCheckIn) : true
        };
        const created = await dbService.createEmployee(newEmployee);
        res.json(created);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

router.put('/:id', async (req, res) => {
    try {
        const updated = await dbService.updateEmployee(req.params.id, req.body);
        res.json(updated);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

router.delete('/:id', async (req, res) => {
    try {
        await dbService.deleteEmployee(req.params.id);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

module.exports = router;
