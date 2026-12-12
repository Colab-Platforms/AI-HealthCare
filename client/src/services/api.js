import axios from 'axios';
import cache from '../utils/cache';
import { affectsHealthScore, invalidateHealthScore } from '../utils/scoreCache';
import { getToken, getRefreshToken, setToken, clearAuthData } from '../utils/authStorage';
import { isPublicPath } from '../utils/publicPaths';

// Determine API URL based on environment
// Determine API URL based on environment
const getApiUrl = () => {
  // 1. If VITE_API_URL is explicitly set (BEST PRACTICE for cross-domain production)
  if (import.meta.env.VITE_API_URL) {
    let url = import.meta.env.VITE_API_URL;
    // CRITICAL: Ensure URL has a protocol (doesn't just start with ai-healthcare...)
    if (!url.startsWith('http')) {
      url = `https://${url}`;
    }
    // CRITICAL: Ensure URL ends with /api if it's the base URL for the backend
    if (!url.endsWith('/api')) {
      url = url.endsWith('/') ? `${url}api` : `${url}/api`;
    }
    return url;
  }

  const currentHost = window.location.hostname;
  
  // 2. Local development
  if (currentHost === 'localhost' || currentHost === '127.0.0.1') {
    const port = import.meta.env.VITE_API_PORT || '5001';
    return `http://localhost:${port}/api`;
  }

  // 3. Mobile dev (different device on same network)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(currentHost)) {
     const port = import.meta.env.VITE_API_PORT || '5001';
     return `http://${currentHost}:${port}/api`;
  }

  // 4. Production - Default to /api (works with Vercel/Netlify proxy)
  // If your backend is moved to a DIFFERENT domain (like Railway),
  // YOU MUST set VITE_API_URL in your deployment dashboard.
  return '/api';
};

const api = axios.create({
  baseURL: getApiUrl(),
  headers: { 'Content-Type': 'application/json' }
});

// Log API configuration on startup
console.log('🔧 API Configuration:', {
  baseURL: api.defaults.baseURL,
  hostname: window.location.hostname,
  isProd: import.meta.env.PROD,
  isDev: import.meta.env.DEV,
  mode: import.meta.env.MODE
});

// Cached GET request wrapper
const cachedGet = async (url, options = {}) => {
  const { ttl = 5 * 60 * 1000, skipCache = false } = options;
  const cacheKey = `api_${url}`;

  // Check cache first
  if (!skipCache) {
    const cached = cache.get(cacheKey);
    if (cached) {
      console.log('📦 Cache hit:', url);
      return { data: cached, fromCache: true };
    }
  }

  // Make API call
  console.log('🌐 API call:', url);
  const response = await api.get(url);

  // Cache the response
  cache.set(cacheKey, response.data, ttl);

  return { ...response, fromCache: false };
};

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  // Clear cache on login/register requests to prevent data leakage
  if (config.url?.includes('auth/login') || config.url?.includes('auth/register')) {
    cache.clear();
  }

  return config;
});

let _refreshing = null; // singleton promise — prevents parallel refresh storms

// A stale token can 401 on a public page too (background calls like FCM
// register fire on every load). Clear the session either way, but only send
// people to /login from pages that actually need it — never from the landing page.
const redirectToLoginIfPrivate = () => {
  const path = window.location.pathname;
  if (isPublicPath(path)) return;
  // Staff panels have their own sign-in page; send them back to the matching tab.
  if (/^\/(admin|tech-admin|super-admin)(\/|$)/.test(path)) {
    const role = path.startsWith('/super-admin') ? 'super' : path.startsWith('/tech-admin') ? 'take' : 'admin';
    window.location.href = `/admin-login?role=${role}`;
    return;
  }
  // window.location.href = '/login';
  window.location.href = '/';
};

api.interceptors.response.use(
  (response) => {
    // Anything that successfully changed data feeding the Health Score drops
    // the cached score and tells anything displaying it to refresh. Doing it
    // here — on the one path every request already passes through — means no
    // logging screen has to remember to, and a screen added later gets it free.
    const method = (response.config?.method || '').toLowerCase();
    const isWrite = method === 'post' || method === 'put' || method === 'patch' || method === 'delete';
    if (isWrite && affectsHealthScore(response.config?.url)) {
      invalidateHealthScore();
    }
    return response;
  },
  async (error) => {
    const original = error.config;
    const skipAutoLogout = original?.skipAutoLogout;
    const code = error.response?.data?.code;

    // Silent token refresh on TOKEN_EXPIRED — only once per request
    if (error.response?.status === 401 && code === 'TOKEN_EXPIRED' && !original._retried) {
      original._retried = true;

      try {
        if (!_refreshing) {
          const refreshToken = getRefreshToken();
          if (!refreshToken) throw new Error('No refresh token');
          _refreshing = api.post('auth/refresh', { refreshToken })
            .then(r => { setToken(r.data.token); return r.data.token; })
            .finally(() => { _refreshing = null; });
        }
        const newToken = await _refreshing;
        original.headers.Authorization = `Bearer ${newToken}`;
        return api(original); // retry original request
      } catch {
        // Refresh failed — force logout
        clearAuthData();
        cache.clear();
        redirectToLoginIfPrivate();
        return Promise.reject(error);
      }
    }

    if (error.response?.status === 401) {
      console.warn('🔓 401 Unauthorized detected for URL:', original?.url);

      if (!skipAutoLogout) {
        clearAuthData();
        cache.clear();
        redirectToLoginIfPrivate();
      }
    } else if (!error.response) {
      console.error('Network Error:', {
        message: error.message,
        apiUrl: api.defaults.baseURL,
        currentHost: window.location.hostname,
        currentPort: window.location.port
      });
    }

    return Promise.reject(error);
  }
);

export const healthService = {
  // Upload report for AI analysis
  uploadReport: (formData) => api.post('health/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 150000 // 150 seconds for heavy AI processing
  }),
  getReports: () => api.get('health/reports'),
  getReport: (id) => api.get(`health/reports/${id}`),
  getReportStatus: (id) => api.get(`health/reports/${id}/status`),
  deleteReport: (id) => api.delete(`health/reports/${id}`),
  getDashboard: (config) => api.get('health/dashboard', config),
  getHealthScore: (config) => api.get('health/score', config),
  getHistory: (reportType) => api.get('health/history', { params: { reportType } }),
  compareReport: (id) => api.get(`health/reports/${id}/compare`),
  chatAboutReport: (id, message, chatHistory) => api.post(`health/reports/${id}/chat`, { message, chatHistory }),
  askAI: (data) => api.post('health/ai-chat', data),
  getMetricInfo: (data) => api.post('health/metric-info', data),
  getReportComparison: () => api.get('health/report-comparison'),
  syncDailyProgress: (data) => api.post('health/daily-progress', data),
  getDailyProgress: (date) => api.get(`health/daily-progress/${date}`),
  getTrends: (params) => api.get('health/trends', { params })
};

export const authService = {
  register: (data) => api.post('auth/register', data),
  registerDoctor: (data) => api.post('auth/register/doctor', data),
  login: (data) => api.post('auth/login', data)
};

export const waitlistService = {
  join: (name, email, meta = {}) => api.post('waitlist', { name, email, ...meta }, {
    timeout: 15000,
    validateStatus: (status) => status < 500 // Accept all non-5xx responses
  }),
  getStats: () => api.get('waitlist/stats'),
  retryFailedEmails: () => api.post('waitlist/retry-failed-emails')
};

export const creatorService = {
  apply: (data) => api.post('creator', data, {
    timeout: 15000,
    validateStatus: (status) => status < 500 // Accept all non-5xx responses
  }),
  list: (params) => api.get('creator', { params }),
  exportExcel: (params) => api.get('creator/export', { params, responseType: 'blob' })
};

export const notificationService = {
  getAll: () => api.get('notifications'),
  getUnreadCount: () => api.get('notifications/unread-count', { skipAutoLogout: true }),
  markAsRead: (id) => api.put(`notifications/${id}/read`),
  markAllAsRead: () => api.put('notifications/mark-all-read'),
  deleteOne: (id) => api.delete(`notifications/${id}`),
  clearAll: () => api.delete('notifications')
};

export const notificationPreferenceService = {
  getPreferences: () => api.get('notification-preferences'),
  updatePreferences: (data) => api.put('notification-preferences', data),
  updateMealTime: (mealType, time) => api.put('notification-preferences/meal-time', { mealType, time }),
  updateSleepSchedule: (time, targetSleepHours) => api.put('notification-preferences/sleep-schedule', { time, targetSleepHours }),
  toggleNotificationType: (type, enabled) => api.put('notification-preferences/toggle', { type, enabled })
};

export const doctorService = {
  // Public (for patients)
  getAll: (params) => api.get('doctors', { params }),
  getById: (id) => api.get(`doctors/${id}`),
  getRecommended: (specializations) => api.get('doctors/recommended', { params: { specializations } }),
  bookAppointment: (data) => api.post('doctors/book', data),
  getAppointments: () => api.get('doctors/appointments'),
  getAppointment: (id) => api.get(`doctors/appointments/${id}`),

  // Consultation methods
  startConsultation: (appointmentId) => api.post(`doctors/appointments/${appointmentId}/start`),
  endConsultation: (appointmentId) => api.post(`doctors/appointments/${appointmentId}/end`),
  getConsultationSummary: (appointmentId) => api.get(`doctors/appointments/${appointmentId}/summary`),
  submitReview: (appointmentId, reviewData) => api.post(`doctors/appointments/${appointmentId}/review`, reviewData),
  downloadPrescription: (appointmentId) => api.get(`doctors/appointments/${appointmentId}/prescription`, { responseType: 'blob' }),

  // Doctor-specific
  getDashboard: () => api.get('doctors/me/dashboard'),
  getMyProfile: () => api.get('doctors/me/profile'),
  updateMyProfile: (data) => api.put('doctors/me/profile', data),
  getMyAppointments: (params) => api.get('doctors/me/appointments', { params }),
  updateAppointmentStatus: (appointmentId, data) => api.patch(`doctors/me/appointments/${appointmentId}`, data),
  getPatientProfile: (patientId, appointmentId) => api.get(`doctors/patient/${patientId}`, { params: { appointmentId } }),
  getDoctorAppointments: (doctorId, status) => api.get(`doctors/${doctorId}/appointments`, { params: { status } }),

  // Availability Management
  getMyAvailability: () => api.get('doctors/me/availability'),
  updateMyAvailability: (data) => api.put('doctors/me/availability', data),
  generateTimeSlots: () => api.post('doctors/me/generate-slots'),
  getDoctorAvailableSlots: (doctorId, date) => api.get(`doctors/${doctorId}/available-slots`, { params: { date } }),
  checkSlotAvailability: (doctorId, date, timeSlot) => api.get(`doctors/${doctorId}/check-slot`, { params: { date, timeSlot } })
};

export const wearableService = {
  connectDevice: (deviceType, deviceName) => api.post('wearables/connect', { deviceType, deviceName }),
  disconnectDevice: (deviceType) => api.post(`wearables/disconnect/${deviceType}`),
  getDevices: () => api.get('wearables/devices'),
  syncOsHealthData: (payload) => api.post('wearables/os-sync', payload),
  syncMetrics: (deviceType, metrics, isAdditive = false) => api.post('wearables/sync', { deviceType, metrics, isAdditive }),
  addHeartRate: (deviceType, bpm, type) => api.post('wearables/heart-rate', { deviceType, bpm, type }),
  addSleepData: (deviceType, sleepData) => api.post('wearables/sleep', { deviceType, sleepData }),
  getDashboard: () => api.get('wearables/dashboard'),
  getHeartRateTrend: (weeks) => api.get('wearables/heart-rate/trend', { params: { weeks } }),
  generateDemoData: (deviceType) => api.post('wearables/demo-data', { deviceType })
};

export const adminService = {
  // Stats
  getStats: (params) => api.get('admin/stats', { params }),

  // Users
  getUsers: (params) => api.get('admin/users', { params }),
  getFilteredUsers: (queryString) => api.get(`admin/users/filter/advanced${queryString}`),
  getUserDetails: (id) => api.get(`admin/users/${id}`),
  updateUserStatus: (id, isActive) => api.patch(`admin/users/${id}/status`, { isActive }),
  updateUserRole: (id, role) => api.patch(`admin/users/${id}/role`, { role }),
  deleteUser: (id) => api.delete(`admin/users/${id}`),
  impersonateUser: (id) => api.post(`admin/users/${id}/impersonate`),

  // Reports
  getReports: (params) => api.get('admin/reports', { params }),

  // Deficiency Rules
  getDeficiencyRules: () => api.get('admin/deficiency-rules'),
  createDeficiencyRule: (data) => api.post('admin/deficiency-rules', data),
  updateDeficiencyRule: (id, data) => api.put(`admin/deficiency-rules/${id}`, data),
  deleteDeficiencyRule: (id) => api.delete(`admin/deficiency-rules/${id}`),

  // Supplements
  getSupplements: () => api.get('admin/supplements'),
  createSupplement: (data) => api.post('admin/supplements', data),
  updateSupplement: (id, data) => api.put(`admin/supplements/${id}`, data),
  deleteSupplement: (id) => api.delete(`admin/supplements/${id}`),

  // Diet Plans
  getDietPlans: (params) => api.get('admin/diet-plans', { params }),
  createDietPlan: (data) => api.post('admin/diet-plans', data),
  updateDietPlan: (id, data) => api.put(`admin/diet-plans/${id}`, data),
  approveDietPlan: (id, status) => api.patch(`admin/diet-plans/${id}/approve`, { status }),
  deleteDietPlan: (id) => api.delete(`admin/diet-plans/${id}`),

  // App version push (version-gate the app reads on launch)
  getAppVersionConfig: () => api.get('admin/app-version'),
  pushAppVersion: (data) => api.post('admin/app-version/push', data),

  // Subscriptions & Billing
  getSubscribers: (params) => api.get('admin/subscriptions', { params }),
  getSubscriptionPayments: (params) => api.get('admin/subscriptions/payments', { params }),
  getRevenueSummary: () => api.get('admin/subscriptions/revenue'),
  overrideSubscription: (userId, data) => api.patch(`admin/subscriptions/${userId}/override`, data),
  downloadPaymentInvoice: (paymentId) => api.get(`admin/subscriptions/payments/${paymentId}/invoice`, { responseType: 'blob' }),

  // Doctors Management
  getDoctors: (params) => api.get('admin/doctors', { params }),
  createDoctor: (data) => api.post('admin/doctors', data),
  updateDoctor: (id, data) => api.put(`admin/doctors/${id}`, data),
  approveDoctor: (id) => api.patch(`admin/doctors/${id}/approve`),
  rejectDoctor: (id, reason) => api.patch(`admin/doctors/${id}/reject`, { reason }),
  deleteDoctor: (id) => api.delete(`admin/doctors/${id}`),
  toggleDoctorVisibility: (id) => api.patch(`admin/doctors/${id}/visibility`),
  getDoctorScheduleOverview: (id) => api.get(`admin/doctors/${id}/schedule-overview`),

  // Food Cache (Global Intelligence)
  getFoodCache: (params) => api.get('admin/food-cache', { params }),
  createFoodCache: (data) => api.post('admin/food-cache', data),
  bulkCreateFoodCache: (data) => api.post('admin/food-cache/bulk', data),
  updateFoodCache: (id, data) => api.put(`admin/food-cache/${id}`, data),
  deleteFoodCache: (id) => api.delete(`admin/food-cache/${id}`),

  // AI Usage Tracking
  getUsageSummary:     (params) => api.get('admin/usage/summary',        { params }),
  getUsageCostOverTime:(params) => api.get('admin/usage/cost-over-time', { params }),
  getUsageByFeature:   (params) => api.get('admin/usage/by-feature',     { params }),
  getUsageByModel:     (params) => api.get('admin/usage/by-model',       { params }),
  getUsageByUser:      (params) => api.get('admin/usage/by-user',        { params }),
  getUsageLogs:        (params) => api.get('admin/usage/logs',           { params }),
  getUsageCacheStats:  (params) => api.get('admin/usage/cache-stats',    { params }),
  getUsageBudget:      (params) => api.get('admin/usage/budget',         { params }),
};

export const activityService = {
  getLogs: (params) => api.get('activity', { params }),
  getStats: (params) => api.get('activity/stats', { params }),
  getLiveUsers: (params) => api.get('activity/live-users', { params }),
  exportLogs: (params) => api.get('activity/export', { params, responseType: 'blob' }),
  exportUsers: () => api.get('activity/export-users', { responseType: 'blob' }),
  getFeatureStats: (params) => api.get('activity/feature-stats', { params }),
  getDauMau: (params) => api.get('activity/dau-mau', { params }),
  getReturningUsers: (params) => api.get('activity/returning-users', { params })
};

export const fcmService = {
  registerToken: (token, platform = 'web', deviceLabel = '') =>
    api.post('notifications/register-token', { token, platform, deviceLabel }),
  deregisterToken: (token) =>
    api.post('notifications/deregister-token', { token }),
};

export const subscriptionService = {
  getSubscription: () => api.get('auth/subscription'),
  getPlans: () => api.get('subscription/plans'),
  subscribe: (planId) => api.post('subscription/subscribe', { planId }),
  cancel: () => api.post('subscription/cancel'),
  getMyPayments: () => api.get('subscription/payments'),
  downloadInvoice: (paymentId) => api.get(`subscription/invoice/${paymentId}`, { responseType: 'blob' }),
};

export const nutritionService = {
  analyzeFood: (foodDescription) => api.post('nutrition/analyze-food', { foodDescription }),
  logMeal: (mealData) => api.post('nutrition/log-meal', mealData),
  getTodayLogs: () => api.get('nutrition/logs/today'),
  getLogs: (date) => api.get('nutrition/logs', { params: { date } }),
  getDailySummary: (date) => api.get('nutrition/summary/daily', { params: { date } }),
  getWeeklySummary: () => api.get('nutrition/summary/weekly'),
  getGoals: () => api.get('nutrition/goals'),
  updateGoals: (goals) => api.put('nutrition/goals', goals),
  deleteNutritionLog: (id) => api.delete(`nutrition/logs/${id}`),
  updateNutritionLog: (id, data) => api.put(`nutrition/logs/${id}`, data)
};

export const exerciseService = {
  logExercise: (exerciseData) => api.post('exercise/log', exerciseData),
  getTodayLogs: () => api.get('exercise/logs/today'),
  getLogs: (params) => api.get('exercise/logs', { params }),
  getDailySummary: (date) => api.get('exercise/summary/daily', { params: { date } }),
  getWeeklySummary: () => api.get('exercise/summary/weekly'),
  getTrends: (range) => api.get('exercise/trends', { params: { range } }),
  getPersonalRecords: () => api.get('exercise/personal-records'),
  updateExerciseLog: (id, data) => api.put(`exercise/logs/${id}`, data),
  deleteExerciseLog: (id) => api.delete(`exercise/logs/${id}`),
  previewHeartRate: (startTime, endTime) =>
    api.get('exercise/heart-rate-preview', { params: { startTime, endTime } }),
  getSessionInsight: (id) => api.get(`exercise/logs/${id}/insight`)
};

export const dietRecommendationService = {
  generateDietPlan: (data) => api.post('diet-recommendations/diet-plan/generate', data, {
    timeout: 180000 // 180 seconds (3 minutes) for AI diet plan generation
  }),
  getActiveDietPlan: (config) => api.get('diet-recommendations/diet-plan/active', config),

  getDietPlanHistory: () => api.get('diet-recommendations/diet-plan/history'),
  getDietPlanById: (planId) => api.get(`diet-recommendations/diet-plan/${planId}`),
  getDietPlanStatus: (planId) => api.get(`diet-recommendations/diet-plan/${planId}/status`),
  rateDietPlan: (planId, rating) => api.post(`diet-recommendations/diet-plan/${planId}/rate`, { rating }),
  generateSupplements: () => api.post('diet-recommendations/supplements/generate', {}, {
    timeout: 120000 // 120 seconds for supplement generation
  }),
  getActiveSupplements: () => api.get('diet-recommendations/supplements/active'),
  trackSupplementUsage: (recommendationId, data) => api.post(`diet-recommendations/supplements/${recommendationId}/track`, data)
};

export const supportService = {
  createTicket: (data) => api.post('support', data),
  getMyTickets: () => api.get('support/my-tickets'),
  getAllTickets: (params) => api.get('support', { params }),
  respondToTicket: (ticketId, data) => api.patch(`support/${ticketId}/respond`, data),
  aiChat: (data, onChunk) => {
    return new Promise((resolve, reject) => {
      const token = getToken();
      const xhr = new XMLHttpRequest();
      const baseURL = api.defaults.baseURL;
      let lastProcessedLength = 0; // Track last processed position
      
      xhr.open('POST', `${baseURL}/support/ai-chat`, true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      xhr.onopen = () => {
        console.log('Stream connection opened');
      };

      xhr.onprogress = () => {
        const response = xhr.responseText;
        // Only process new data since last time
        const newData = response.slice(lastProcessedLength);
        lastProcessedLength = response.length;
        
        const lines = newData.split('\n');
        
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const json = JSON.parse(line.slice(6));
              if (json.chunk) {
                console.log('Chunk received:', json.chunk);
                onChunk(json.chunk);
              } else if (json.done) {
                console.log('Stream completed');
              } else if (json.error) {
                console.error('Stream error:', json.error);
                reject(new Error(json.error));
              }
            } catch (e) {
              console.error('Parse error:', e);
            }
          }
        }
      };

      xhr.onerror = () => {
        reject(new Error('Network error'));
      };

      xhr.onload = () => {
        if (xhr.status === 200) {
          resolve({ data: { success: true } });
        } else {
          reject(new Error(`HTTP ${xhr.status}`));
        }
      };

      xhr.send(JSON.stringify(data));
    });
  }
};

export const metricsService = {
  // Log a new metric
  logMetric: (data) => api.post('metrics', data),
  
  // Get metrics by type
  getMetricsByType: (type, params) => api.get(`metrics/${type}`, { params }),
  getBloodSugar: (params) => api.get('metrics/blood_sugar', { params }),
  getHba1c: (params) => api.get('metrics/hba1c', { params }),
  getWeight: (params) => api.get('metrics/weight', { params }),
  getBloodPressure: (params) => api.get('metrics/blood_pressure', { params }),
  getHeartRate: (params) => api.get('metrics/heart_rate', { params }),
  
  // Get summary
  getSummary: (types) => api.get('metrics/summary/latest', { params: { types: types.join(',') } }),
  
  // Get analysis
  getGlucoseAnalysis: () => api.get('metrics/analysis/glucose'),
  getWeightAnalysis: () => api.get('metrics/analysis/weight'),
  
  // Get trends
  getGlucoseTrends: (days) => api.get('metrics/trends/glucose', { params: { days } }),
  getWeightTrends: (days) => api.get('metrics/trends/weight', { params: { days } })
};

export const gamificationService = {
  getProfile: () => api.get('gamification/profile')
};

export const privacyService = {
  getConsent:          ()       => api.get('/privacy/consent'),
  recordConsent:       (payload) => api.post('/privacy/consent', payload),
  updateSettings:      (payload) => api.put('/privacy/settings', payload),
  requestDeletion:     ()       => api.post('/privacy/delete-account'),
  cancelDeletion:      ()       => api.post('/privacy/cancel-deletion'),
};

export default api;

// Shop admin (in-app shop: orders, refunds, catalog, carts, customers) — /api/shop/admin
export const shopAdminService = {
  overview: (range) => api.get('shop/admin/overview', { params: { range } }),
  attention: () => api.get('shop/admin/attention'),
  orders: (params) => api.get('shop/admin/orders', { params }),
  order: (orderId) => api.get(`shop/admin/orders/${orderId}`),
  retrySync: (orderId) => api.post(`shop/admin/orders/${orderId}/retry-sync`),
  resolveReview: (orderId, note) => api.post(`shop/admin/orders/${orderId}/review/resolve`, { note }),
  cancelOrder: (orderId, reason) => api.post(`shop/admin/orders/${orderId}/cancel`, { reason }),
  createRefund: (orderId, data) => api.post(`shop/admin/orders/${orderId}/refunds`, data),
  approveRefund: (orderId, refundId) => api.post(`shop/admin/orders/${orderId}/refunds/${refundId}/approve`),
  retryRefund: (orderId, refundId) => api.post(`shop/admin/orders/${orderId}/refunds/${refundId}/retry`),
  markRefundPaid: (orderId, refundId, data) => api.post(`shop/admin/orders/${orderId}/refunds/${refundId}/mark-paid`, data),
  manualRefund: (orderId, data) => api.post(`shop/admin/orders/${orderId}/refunds/manual`, data),
  products: () => api.get('shop/admin/products'),
  syncCatalog: () => api.post('shop/admin/products/sync'),
  carts: (params) => api.get('shop/admin/carts', { params }),
  customers: (q) => api.get('shop/admin/customers', { params: { q } }),
  customer: (userId) => api.get(`shop/admin/customers/${userId}`),
  refunds: (status) => api.get('shop/admin/refunds', { params: { status } }),
};


// Three-level admin API (Admin / Tech Admin / Super Admin): analytics, approval requests, audit log.
export const adminV1Service = {
  permissions: () => api.get('admin/v1/me/permissions'),

  // Analytics (group totals only; groups under 10 users are hidden by the server)
  platform: (params) => api.get('admin/v1/analytics/platform', { params }),
  retention: () => api.get('admin/v1/analytics/retention'),
  features: (params) => api.get('admin/v1/analytics/features', { params }),
  regional: (params) => api.get('admin/v1/analytics/regional', { params }),
  behaviour: () => api.get('admin/v1/analytics/behaviour'),

  // Approval requests
  createRequest: (body) => api.post('admin/v1/requests', body),
  listRequests: (params) => api.get('admin/v1/requests', { params }),
  getRequest: (id) => api.get(`admin/v1/requests/${id}`),
  cancelRequest: (id) => api.post(`admin/v1/requests/${id}/cancel`),
  approveRequest: (id, comment) => api.post(`admin/v1/requests/${id}/approve`, { comment }),
  rejectRequest: (id, comment) => api.post(`admin/v1/requests/${id}/reject`, { comment }),
  requestChanges: (id, comment) => api.post(`admin/v1/requests/${id}/request-changes`, { comment }),

  // Audit log
  auditLogs: (params) => api.get('admin/v1/audit-logs', { params }),

  // Notifications to user segments
  notifyAudience: () => api.get('admin/v1/notifications/audience'),
  sendNotification: (body) => api.post('admin/v1/notifications/send', body),
};

// Food DB admin (AI-added foods) — /api/admin/foods (docs/FOOD_DB_FLOW.md 8.4)
export const foodAdminService = {
  foods: (params) => api.get('admin/foods', { params }),
  approveFood: (foodId) => api.post(`admin/foods/${foodId}/approve`),
  rejectFood: (foodId, note) => api.post(`admin/foods/${foodId}/reject`, { note }),
};
