import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private apiUrl = 'https://mr-hungry-kitchen-api.malinayailyjea.workers.dev/api';

  constructor(private http: HttpClient) {}

  // ==========================================
  // AUTHENTICATION & LOGIN API
  // ==========================================
  loginUser(credentials: { username: string; email: string; password: string }): Observable<any> {
    return this.http.post(`${this.apiUrl}/login`, credentials);
  }

  changePassword(payload: {
    email: string;
    currentPassword: string;
    newPassword: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/change-password`, payload);
  }

  // ==========================================
  // MENU & CATALOG API
  // ==========================================

  // Fetch all menu items from D1
  getMenuItems(): Observable<any> {
    return this.http.get(`${this.apiUrl}/menu`);
  }

  // Create a new pre-order and generate QR pass
  createPreOrder(orderData: any): Observable<any> {
    return this.http.post(`${this.apiUrl}/pre-orders`, orderData);
  }

  // Add a new menu item (accepts FormData or JSON payload)
  addMenuItem(itemData: FormData | Record<string, any>): Observable<any> {
    return this.http.post(`${this.apiUrl}/menu`, itemData);
  }

  // Update an existing menu item by ID (accepts FormData or JSON payload)
  updateMenuItem(id: number | string, itemData: FormData | Record<string, any>): Observable<any> {
    return this.http.put(`${this.apiUrl}/menu/${encodeURIComponent(String(id))}`, itemData);
  }

  // Update stock count for a menu item by ID
  updateMenuStock(id: number | string, stock: number): Observable<any> {
    return this.http.patch(`${this.apiUrl}/menu/${encodeURIComponent(String(id))}/stock`, { stock });
  }

  // Delete an existing menu item by ID from D1
  deleteMenuItem(id: number | string): Observable<any> {
    return this.http.delete(`${this.apiUrl}/menu/${encodeURIComponent(String(id))}`);
  }

  // ==========================================
  // XENDIT PAYMENT API
  // ==========================================

  // Create a Xendit Invoice via backend (customer or counter order)
  createXenditInvoice(payload: {
    passCode?: string;
    externalId?: string;
    amount: number;
    customerEmail?: string;
    customerName?: string;
    paymentMethod?: string;
    description?: string;
    returnPath?: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/payments/xendit/create-invoice`, payload);
  }

  // Alias used by Counter Kiosk checkout flow
  createXenditPayment(payload: {
    externalId: string;
    passCode?: string;
    amount: number;
    customerEmail?: string;
    customerName?: string;
    paymentMethod?: string;
    description?: string;
    returnPath?: string;
  }): Observable<any> {
    return this.createXenditInvoice({
      ...payload,
      passCode: payload.passCode || payload.externalId
    });
  }

  // Verify Xendit Invoice payment status and sync order status in D1
  checkXenditInvoice(invoiceId: string): Observable<any> {
    return this.http.get(`${this.apiUrl}/payments/xendit/invoice/${encodeURIComponent(invoiceId)}`);
  }

  // ==========================================
  // ORDERS & QR PASS API
  // ==========================================

  // Save a customer or counter order / QR pass to D1
  createOrder(orderPayload: any): Observable<any> {
    return this.http.post(`${this.apiUrl}/orders`, orderPayload);
  }

  // Fetch orders (sends current user's customerId, customerEmail, customerName, and role unless overridden)
  getOrders(params?: {
    passCode?: string;
    customerId?: any;
    customerEmail?: string;
    customerName?: string;
    role?: string;
  }): Observable<any> {
    let httpParams = new HttpParams();
    let sessionUser: any = null;

    const sessionData = localStorage.getItem('currentUser');
    if (sessionData) {
      try {
        sessionUser = JSON.parse(sessionData);
      } catch {
        sessionUser = null;
      }
    }

    const resolvedPassCode = params?.passCode;
    const resolvedCustomerId =
      params?.customerId !== undefined && params?.customerId !== null && String(params.customerId).trim() !== ''
        ? String(params.customerId).trim()
        : (sessionUser?.id !== undefined && sessionUser?.id !== null && String(sessionUser.id).trim() !== ''
            ? String(sessionUser.id).trim()
            : '');

    const resolvedCustomerEmail = params?.customerEmail
      ? String(params.customerEmail).toLowerCase().trim()
      : (sessionUser?.email ? String(sessionUser.email).toLowerCase().trim() : '');

    const resolvedCustomerName = params?.customerName
      ? String(params.customerName).trim()
      : (sessionUser?.name || sessionUser?.username ? String(sessionUser.name || sessionUser.username).trim() : '');

    const resolvedRole = params?.role
      ? String(params.role).trim()
      : (sessionUser?.role ? String(sessionUser.role).trim() : '');

    if (resolvedPassCode) {
      httpParams = httpParams.set('passCode', String(resolvedPassCode).trim());
    }
    if (resolvedCustomerId) {
      httpParams = httpParams.set('customerId', resolvedCustomerId);
    }
    if (resolvedCustomerEmail) {
      httpParams = httpParams.set('customerEmail', resolvedCustomerEmail);
    }
    if (resolvedCustomerName) {
      httpParams = httpParams.set('customerName', resolvedCustomerName);
    }
    if (resolvedRole) {
      httpParams = httpParams.set('role', resolvedRole);
    }

    return this.http.get(`${this.apiUrl}/orders`, { params: httpParams });
  }

  // Update payment status, order workflow status, or edited/voided items by passCode
  updateOrderStatus(
    passCode: string,
    payload: {
      payment_status?: string;
      order_status?: string;
      estimated_pickup_minutes?: number;
      items?: any[];
      subtotal?: number;
      total?: number;
      customer_note?: string;
      role?: string;
      adminPassword?: string;
    }
  ): Observable<any> {
    return this.http.patch(`${this.apiUrl}/orders/${encodeURIComponent(passCode)}`, payload);
  }

  // Alias used by Kiosk partial-item voiding and order item updates
  updateOrder(
    passCode: string,
    payload: {
      payment_status?: string;
      order_status?: string;
      estimated_pickup_minutes?: number;
      items?: any[];
      subtotal?: number;
      total?: number;
      customer_note?: string;
      role?: string;
      adminPassword?: string;
    }
  ): Observable<any> {
    return this.updateOrderStatus(passCode, payload);
  }

  // Cancel an order (direct for Admin, or with Admin password authorization for Staff)
  cancelOrder(
    passCode: string,
    payload: {
      role?: string;
      adminPassword?: string;
      reason?: string;
    }
  ): Observable<any> {
    return this.http.post(`${this.apiUrl}/orders/${encodeURIComponent(passCode)}/cancel`, payload);
  }

  // Void one or multiple orders (direct for Admin, or with Admin password authorization for Staff)
  voidOrders(
    passCodes: string[],
    payload: {
      role?: string;
      adminPassword?: string;
      reason?: string;
    }
  ): Observable<any> {
    return this.http.post(`${this.apiUrl}/orders/void`, {
      passCodes,
      ...payload
    });
  }

  // Permanently delete an order (direct for Admin, or with Admin password authorization for Staff)
  deleteOrder(
    passCode: string,
    payload: {
      role?: string;
      adminPassword?: string;
    }
  ): Observable<any> {
    let params = new HttpParams();
    if (payload?.role) {
      params = params.set('role', payload.role);
    }
    if (payload?.adminPassword) {
      params = params.set('adminPassword', payload.adminPassword);
    }

    return this.http.delete(`${this.apiUrl}/orders/${encodeURIComponent(passCode)}`, {
      params,
      body: payload
    });
  }

  // ==========================================
  // USER & ROLE MANAGEMENT API (ADMIN)
  // ==========================================

  // Fetch all users from D1 for Admin dashboard
  getUsers(): Observable<any> {
    return this.http.get(`${this.apiUrl}/users`);
  }

  // Update user role ('customer' | 'staff' | 'admin') in D1
  updateUserRole(userId: number | string, role: string): Observable<any> {
    return this.http.patch(`${this.apiUrl}/users/${encodeURIComponent(String(userId))}/role`, { role });
  }

  // Delete a user account by ID from D1
  deleteUser(userId: number | string): Observable<any> {
    return this.http.delete(`${this.apiUrl}/users/${encodeURIComponent(String(userId))}`);
  }

  // ==========================================
  // ACTIVITY LOGS API (SYNCED WITH D1)
  // ==========================================

  // Fetch all activity logs from D1
  getActivityLogs(): Observable<any> {
    return this.http.get(`${this.apiUrl}/logs`);
  }

  // Save a new activity log entry to D1
  addActivityLog(payload: {
    category: string;
    actor: string;
    role: string;
    action: string;
    email?: string;
    details?: string;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/logs`, payload);
  }

  // Clear all activity logs in D1
  clearActivityLogs(): Observable<any> {
    return this.http.delete(`${this.apiUrl}/logs`);
  }

  // ==========================================
  // LOYALTY POINTS API (SYNCED WITH D1)
  // ==========================================

  // Fetch all customer loyalty points from D1
  getLoyaltyPoints(): Observable<any> {
    return this.http.get(`${this.apiUrl}/loyalty`);
  }

  // Save or update a customer's loyalty points in D1
  saveLoyaltyPoints(payload: {
    customerId: number;
    customerEmail: string;
    points: number;
  }): Observable<any> {
    return this.http.post(`${this.apiUrl}/loyalty`, payload);
  }
}