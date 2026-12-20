/**
 * API modules for the extended features: audit log, leave, helpdesk tickets,
 * attrition analytics, and the policy assistant. Kept separate from the core
 * employee/org/dashboard calls in `employees.ts`.
 */
import api from './client';
import type {
  AuditLog,
  LeaveRequest,
  LeaveBalance,
  LeavePreview,
  LeaveType,
  HalfDaySlot,
  Holiday,
  Ticket,
  TicketCategory,
  TicketPriority,
  TicketStatus,
  AttritionReport,
  PolicySummary,
  PolicyAnswer,
  PayrollRun,
  Payslip,
} from '../types';

export const auditApi = {
  list: async (params: { action?: string; search?: string; page?: number } = {}): Promise<AuditLog[]> => {
    const { data } = await api.get('/audit', { params });
    return data.data;
  },
};

export const leaveApi = {
  list: async (params: { status?: string; scope?: 'mine' | 'inbox' } = {}): Promise<LeaveRequest[]> => {
    const { data } = await api.get('/leave', { params });
    return data.data;
  },
  balance: async (): Promise<LeaveBalance[]> => {
    const { data } = await api.get('/leave/balance');
    return data.data;
  },
  /**
   * Prices a date range without submitting it, so the form can show how many
   * working days it will actually cost before the employee commits.
   */
  preview: async (payload: {
    startDate: string;
    endDate: string;
    halfDay?: HalfDaySlot | null;
  }): Promise<LeavePreview> => {
    const { data } = await api.post('/leave/preview', payload);
    return data.data;
  },
  create: async (payload: {
    type: LeaveType;
    startDate: string;
    endDate: string;
    reason?: string;
    halfDay?: HalfDaySlot | null;
  }): Promise<LeaveRequest> => {
    const { data } = await api.post('/leave', payload);
    return data.data;
  },
  decide: async (id: string, decision: 'approved' | 'rejected', reviewNote = ''): Promise<LeaveRequest> => {
    const { data } = await api.patch(`/leave/${id}/decision`, { decision, reviewNote });
    return data.data;
  },
  cancel: async (id: string): Promise<void> => {
    await api.patch(`/leave/${id}/cancel`);
  },
};

export const holidayApi = {
  list: async (year?: number): Promise<Holiday[]> => {
    const { data } = await api.get('/holidays', { params: year ? { year } : {} });
    return data.data;
  },
  create: async (payload: { date: string; name: string; region?: string }): Promise<Holiday> => {
    const { data } = await api.post('/holidays', payload);
    return data.data;
  },
  remove: async (id: string): Promise<void> => {
    await api.delete(`/holidays/${id}`);
  },
};

export const ticketApi = {
  list: async (params: { status?: string; category?: string } = {}): Promise<Ticket[]> => {
    const { data } = await api.get('/tickets', { params });
    return data.data;
  },
  get: async (id: string): Promise<Ticket> => {
    const { data } = await api.get(`/tickets/${id}`);
    return data.data;
  },
  create: async (payload: { subject: string; description: string; category: TicketCategory; priority: TicketPriority }): Promise<Ticket> => {
    const { data } = await api.post('/tickets', payload);
    return data.data;
  },
  update: async (id: string, payload: { status?: TicketStatus; priority?: TicketPriority; category?: TicketCategory; assignedTo?: string | null }): Promise<Ticket> => {
    const { data } = await api.patch(`/tickets/${id}`, payload);
    return data.data;
  },
  comment: async (id: string, body: string): Promise<Ticket> => {
    const { data } = await api.post(`/tickets/${id}/comments`, { body });
    return data.data;
  },
};

export const analyticsApi = {
  attrition: async (): Promise<AttritionReport> => {
    const { data } = await api.get('/analytics/attrition');
    return data.data;
  },
};

export const policyApi = {
  list: async (): Promise<PolicySummary[]> => {
    const { data } = await api.get('/policies');
    return data.data;
  },
  ask: async (question: string): Promise<PolicyAnswer> => {
    const { data } = await api.post('/policies/ask', { question });
    return data.data;
  },
};

export const payrollApi = {
  runs: async (): Promise<PayrollRun[]> => {
    const { data } = await api.get('/payroll/runs');
    return data.data;
  },
  run: async (id: string): Promise<{ run: PayrollRun; payslips: Payslip[] }> => {
    const { data } = await api.get(`/payroll/runs/${id}`);
    return data.data;
  },
  /** Prepares a draft for the month, or recomputes it if a draft already exists. */
  prepare: async (period: string): Promise<PayrollRun> => {
    const { data } = await api.post('/payroll/runs', { period });
    return data.data;
  },
  finalize: async (id: string): Promise<PayrollRun> => {
    const { data } = await api.post(`/payroll/runs/${id}/finalize`);
    return data.data;
  },
  discard: async (id: string): Promise<void> => {
    await api.delete(`/payroll/runs/${id}`);
  },
  /** Downloads the run as CSV (goes through the API client so auth is attached). */
  exportCsv: async (run: PayrollRun): Promise<void> => {
    const { data } = await api.get(`/payroll/runs/${run._id}/export`, { responseType: 'blob' });
    const url = URL.createObjectURL(data as Blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `payroll-${run.period}${run.status === 'draft' ? '-DRAFT' : ''}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  },
  myPayslips: async (): Promise<Payslip[]> => {
    const { data } = await api.get('/payroll/payslips/mine');
    return data.data;
  },
};
