import api from './api';

// Fuel grades
export const getFuelGrades      = ()        => api.get('/fuel-grades');
export const createFuelGrade    = (data)    => api.post('/fuel-grades', data);
export const updateFuelGrade    = (id, d)   => api.put(`/fuel-grades/${id}`, d);
export const deleteFuelGrade    = (id)      => api.delete(`/fuel-grades/${id}`);

// Tanks
export const getTanks           = (params)  => api.get('/tanks', { params: params || {} });
export const getTankInsights    = ()        => api.get('/tanks/insights');   // UX-7
export const getStationDay      = (date, shiftType) => api.get('/station-day', { params: { ...(date ? { date } : {}), ...(shiftType ? { shift_type: shiftType } : {}) } });   // UX-10
export const getTank            = (id)      => api.get(`/tanks/${id}`);
export const createTank         = (d)       => api.post('/tanks', d);
export const updateTank         = (id, d)   => api.put(`/tanks/${id}`, d);
export const deleteTank         = (id)      => api.delete(`/tanks/${id}`);
export const dipTank            = (id, d)   => api.post(`/tanks/${id}/dip`, d);
export const getTankBinCard     = (id, p)   => api.get(`/tanks/${id}/bin-card`, { params: p });
export const getTankGroupBinCard = (code, p) => api.get(`/tanks/group/${code}/bin-card`, { params: p });
// Cross-tank bin card — every tank movement, filterable by grade / tank / date.
export const getFuelBinCard     = (params)  => api.get('/tanks/bin-card', { params: params || {} });

// Tank Dips — one per tank per SHIFT (shift_id). Falls back to a date
// filter when no shift context is passed (legacy).
export const getTankDips        = (params)  => api.get('/tank-dips', { params: typeof params === 'string' ? { date: params } : (params || {}) });
export const saveTankDip        = (d)       => api.post('/tank-dips', d);
export const postTankDipAdjustment = (id)   => api.post(`/tank-dips/${id}/post-adjustment`);
export const deleteTankDip      = (id)      => api.delete(`/tank-dips/${id}`);

// Fuel shift approvals — Admin sign-off per (date, DAY|NIGHT). On
// approve: auto-posts that shift window's dips as ledger adjustments
// and locks every attendant in the window.
export const approveShift       = (date, type, n) => api.post(`/fuel-shift-approvals/${date}/${type}/approve`, { notes: n || '' });
export const unApproveShift     = (date, type)    => api.post(`/fuel-shift-approvals/${date}/${type}/un-approve`);

// Pumps + nozzles
export const getPumpsWithNozzles = ()        => api.get('/pumps');
export const createPump         = (d)       => api.post('/pumps', d);
export const updatePump         = (id, d)   => api.put(`/pumps/${id}`, d);
export const deletePump         = (id)      => api.delete(`/pumps/${id}`);
export const getNozzles         = ()        => api.get('/pumps/nozzles/list');
export const createNozzle       = (d)       => api.post('/pumps/nozzles', d);
export const updateNozzle       = (id, d)   => api.put(`/pumps/nozzles/${id}`, d);
export const deleteNozzle       = (id)      => api.delete(`/pumps/nozzles/${id}`);

// Fleet customers + vehicles
export const getFleetCustomers  = ()        => api.get('/fleet-customers');
export const getFleetCustomer   = (id)      => api.get(`/fleet-customers/${id}`);
export const createFleetCustomer = (d)      => api.post('/fleet-customers', d);
export const updateFleetCustomer = (id, d)  => api.put(`/fleet-customers/${id}`, d);
export const deleteFleetCustomer = (id)     => api.delete(`/fleet-customers/${id}`);
export const addFleetVehicle    = (fcId, d) => api.post(`/fleet-customers/${fcId}/vehicles`, d);
export const updateFleetVehicle = (vid, d)  => api.put(`/fleet-customers/vehicles/${vid}`, d);
export const deleteFleetVehicle = (vid)     => api.delete(`/fleet-customers/vehicles/${vid}`);
// F3 — merge fleet accounts into Customers (Administrators)
export const getFleetMergePlan  = ()        => api.get('/fleet-customers/merge/plan');
export const applyFleetMerge    = (resolve) => api.post('/fleet-customers/merge/apply', { confirm: true, resolve });
export const undoFleetMerge     = (logId)   => api.post('/fleet-customers/merge/undo', { confirm: true, log_id: logId || null });
export const getFleetMergeLog   = ()        => api.get('/fleet-customers/merge/log');

// Fuel deliveries (GRN)
export const getFuelDeliveries  = ()        => api.get('/fuel-deliveries');
export const createFuelDelivery = (d)       => api.post('/fuel-deliveries', d);
export const deleteFuelDelivery = (id)      => api.delete(`/fuel-deliveries/${id}`);
// 2026-12-18 — Phase 2 Fuel Delivery refactor. Pending HQ POs waiting
// to be received at this branch, and the receive endpoint.
export const getFuelDeliveriesPending = ()  => api.get('/fuel-deliveries/pending');
export const receiveFuelDelivery      = (d) => api.post('/fuel-deliveries/receive', d);

// Attendant shifts
export const getShifts          = (params)  => api.get('/attendant-shifts', { params });
// 2026-12-16 — shifts worked per attendant (an overnight shift counts as 2).
export const getShiftsWorked    = (params)  => api.get('/attendant-shifts/shifts-worked', { params });
export const getCurrentShift    = ()        => api.get('/attendant-shifts/current');
export const getShift           = (id)      => api.get(`/attendant-shifts/${id}`);
export const openShift          = (d)       => api.post('/attendant-shifts/open', d);
export const closeShift         = (id, d)   => api.post(`/attendant-shifts/${id}/close`, d);
export const reopenShift        = (id)      => api.post(`/attendant-shifts/${id}/reopen`);
export const deleteShift        = (id, pwd) => api.post(`/attendant-shifts/${id}/delete`, { password: pwd });
export const addShiftCreditSale = (id, d)   => api.post(`/attendant-shifts/${id}/credit-sales`, d);
export const deleteShiftCreditSale = (cid)  => api.delete(`/attendant-shifts/credit-sales/${cid}`);
export const getAllTickets      = (params)  => api.get('/attendant-shifts/all-tickets', { params });
export const getDailyRollup     = (date)    => api.get('/attendant-shifts/daily-rollup', { params: { date } });
export const getDaySummary      = (date, shift_type) => api.get('/attendant-shifts/day-summary',  { params: { date, shift_type: shift_type || undefined } });
export const finalizeShift      = (id, d)   => api.post(`/attendant-shifts/${id}/finalize`, d);

// Fuel sales
export const getFuelSales       = (params)  => api.get('/fuel-sales', { params });
export const createFuelSale     = (d)       => api.post('/fuel-sales', d);
export const deleteFuelSale     = (id)      => api.delete(`/fuel-sales/${id}`);
