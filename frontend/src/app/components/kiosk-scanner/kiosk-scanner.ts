import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { Html5Qrcode } from 'html5-qrcode';

export interface CounterCartLine {
  id: number | string;
  name: string;
  price: number;
  quantity: number;
  image_url?: string;
}

export interface VoidItemDraftLine {
  id?: number | string;
  name: string;
  price: number;
  originalQty: number;
  remainingQty: number;
  note?: string;
}

export interface CompletedDateSubGroup {
  dateKey: string;
  dateLabel: string;
  count: number;
  totalAmount: number;
  orders: any[];
}

export interface CompletedMonthGroup {
  monthKey: string;
  monthLabel: string;
  count: number;
  totalAmount: number;
  dateGroups: CompletedDateSubGroup[];
}

const SYNC_CHANNEL_NAME = 'mr_hungry_sync';

@Component({
  selector: 'app-kiosk-scanner',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './kiosk-scanner.html',
  styleUrl: './kiosk-scanner.css'
})
export class KioskScanner implements OnInit, OnDestroy {
  isLoading: boolean = true;
  isAdminUser: boolean = false;
  currentRole: string = 'staff';
  currentUser: any = null;

  private syncChannel: BroadcastChannel | null = null;
  private pollTimer: any = null;

  loadingMessages: string[] = [
    'Booting Staff Terminal Station #1...',
    'Connecting to QR Pass & Order database...',
    'Synchronizing real-time kitchen queue...',
    'Preparing Counter Kiosk & Scanner...'
  ];
  currentLoadingMessage: string = this.loadingMessages[0];
  private messageInterval: any;

  activeTab: 'scanner' | 'kiosk' | 'orders' | 'stocks' = 'scanner';
  scannedCode: string = '';
  currentOrder: any = null;
  receiptOrder: any = null;
  lookupError: string = '';

  // Admin Password Authorization Modal for Cancelling Orders
  showCancelAuthModal: boolean = false;
  orderPendingCancel: any = null;
  cancelAdminPassword: string = '';
  cancelReasonInput: string = '';
  cancelAuthError: string = '';
  cancellingOrder: boolean = false;

  // Admin Password Authorization Modal for Voiding Individual Items or Entire Orders
  showVoidAuthModal: boolean = false;
  ordersPendingVoid: any[] = [];
  voidDraftItems: VoidItemDraftLine[] = [];
  voidAdminPassword: string = '';
  voidReasonInput: string = '';
  voidAuthError: string = '';
  voidingOrders: boolean = false;

  // Live Camera & Image QR Scanner State
  cameraScanning: boolean = false;
  cameraError: string = '';
  cameras: Array<{ id: string; label: string }> = [];
  selectedCameraId: string = '';
  private html5QrCode: Html5Qrcode | null = null;

  // Counter Kiosk State
  menuItems: any[] = [];
  kioskSearchQuery: string = '';
  selectedKioskCategory: string = 'All';
  counterCart: CounterCartLine[] = [];
  counterCustomerName: string = '';
  counterQueueNumber: string = '';
  counterDiningOption: 'dine-in' | 'take-out' = 'dine-in';
  counterPaymentOption: 'cash' | 'gcash' | 'maya' | 'card' = 'cash';
  counterOrderError: string = '';
  counterOrderSuccess: string = '';
  submittingCounterOrder: boolean = false;
  xenditCheckoutUrl: string = '';

  // Stocks Tab State
  stockSearchQuery: string = '';
  stockFilter: 'all' | 'low' | 'out' = 'all';
  stockRestockAmount: Record<string, number> = {};
  stockStatusMessage: string = '';

  // Completed Orders Month Filter
  selectedCompletedMonth: string = 'all';

  orders: any[] = [];

  constructor(
    private apiService: ApiService,
    private cdr: ChangeDetectorRef,
    private router: Router
  ) {}

  ngOnInit(): void {
    const sessionData = localStorage.getItem('currentUser');
    if (sessionData) {
      try {
        const user = JSON.parse(sessionData);
        this.currentUser = user;
        const role = String(user?.role || 'staff').toLowerCase().trim();
        this.currentRole = role;
        this.isAdminUser =
          role === 'admin' ||
          role === 'master_admin' ||
          role === 'main_admin';
      } catch {
        this.currentUser = null;
        this.currentRole = 'staff';
        this.isAdminUser = false;
      }
    }

    this.logStaffActivity('Logged in', 'Logged into Staff Kiosk Terminal');
    this.setupRealtimeSync();
    this.startLoadingMessages();
    this.refreshCounterQueueNumber();
    this.loadOrders();
    this.loadInventory();

    setTimeout(() => {
      this.isLoading = false;
      this.stopLoadingMessages();
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 1000);
  }

  ngOnDestroy(): void {
    this.stopLoadingMessages();
    this.stopCamera();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.syncChannel) {
      this.syncChannel.close();
      this.syncChannel = null;
    }
  }

  private logStaffActivity(action: string, details: string, emailOverride?: string): void {
    const actor = this.currentUser?.name || this.currentUser?.username || (this.isAdminUser ? 'Admin' : 'Staff');
    const roleLabel = this.isAdminUser ? 'ADMIN' : 'STAFF';
    const category = this.isAdminUser ? 'admin_action' : 'staff_action';
    const email = emailOverride || this.currentUser?.email || actor;

    this.apiService
      .addActivityLog({
        category,
        actor,
        role: roleLabel,
        action,
        email,
        details
      })
      .subscribe({ error: () => {} });
  }

  private setupRealtimeSync(): void {
    if (typeof BroadcastChannel !== 'undefined') {
      this.syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      this.syncChannel.onmessage = (event: MessageEvent) => {
        const msg = event?.data;
        if (!msg || msg.source === 'staff') return;
        if (msg.type === 'ORDERS_UPDATED') {
          this.loadOrders();
        } else if (msg.type === 'STOCK_UPDATED' || msg.type === 'CATALOG_UPDATED') {
          this.loadInventory();
        }
      };
    }

    this.pollTimer = setInterval(() => {
      this.loadOrders();
      if (this.activeTab === 'stocks' || this.activeTab === 'kiosk') {
        this.loadInventory();
      }
    }, 8000);
  }

  private broadcastSync(type: 'ORDERS_UPDATED' | 'STOCK_UPDATED' | 'CATALOG_UPDATED'): void {
    if (this.syncChannel) {
      this.syncChannel.postMessage({ type, source: 'staff', at: Date.now() });
    }
    localStorage.setItem('mrHungryLastSync', JSON.stringify({ type, source: 'staff', at: Date.now() }));
  }

  startLoadingMessages(): void {
    let index = 0;
    this.currentLoadingMessage = this.loadingMessages[0];
    this.stopLoadingMessages();

    this.messageInterval = setInterval(() => {
      index = (index + 1) % this.loadingMessages.length;
      this.currentLoadingMessage = this.loadingMessages[index];
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 1200);
  }

  stopLoadingMessages(): void {
    if (this.messageInterval) {
      clearInterval(this.messageInterval);
      this.messageInterval = null;
    }
  }

  onSelectTab(tab: 'scanner' | 'kiosk' | 'orders' | 'stocks'): void {
    if (tab !== 'scanner' && this.cameraScanning) {
      this.stopCamera();
    }
    this.activeTab = tab;
    if (tab === 'kiosk' || tab === 'stocks') {
      this.loadInventory();
    }
    if (tab === 'orders' || tab === 'scanner') {
      this.loadOrders();
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  openOwnKiosk(): void {
    this.router.navigate(['/menu']);
  }

  logout(): void {
    this.logStaffActivity('Logged out', 'Signed out of Staff Kiosk Terminal');
    this.stopCamera();
    localStorage.removeItem('currentUser');
    this.router.navigate(['/login']);
  }

  // ==========================================
  // CANCEL ORDER (DIRECT FOR ADMIN / PASSWORD OVERRIDE FOR STAFF)
  // ==========================================
  openCancelOrderModal(order: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (!order?.passCode) return;

    this.orderPendingCancel = order;
    this.cancelAdminPassword = '';
    this.cancelReasonInput = '';
    this.cancelAuthError = '';
    this.cancellingOrder = false;
    this.showCancelAuthModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeCancelOrderModal(): void {
    this.showCancelAuthModal = false;
    this.orderPendingCancel = null;
    this.cancelAdminPassword = '';
    this.cancelReasonInput = '';
    this.cancelAuthError = '';
    this.cancellingOrder = false;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  submitOrderCancellation(): void {
    if (!this.orderPendingCancel?.passCode || this.cancellingOrder) return;

    if (!this.isAdminUser && !this.cancelAdminPassword.trim()) {
      this.cancelAuthError = 'Please enter an Admin password to authorize cancellation.';
      this.cdr.markForCheck();
      this.cdr.detectChanges();
      return;
    }

    this.cancellingOrder = true;
    this.cancelAuthError = '';

    const target = this.orderPendingCancel;
    const reason = this.cancelReasonInput.trim();

    this.apiService
      .cancelOrder(target.passCode, {
        role: this.isAdminUser ? 'admin' : 'staff',
        adminPassword: this.isAdminUser ? undefined : this.cancelAdminPassword,
        reason
      })
      .subscribe({
        next: (res: any) => {
          const cancelledStatus = res?.orderStatus || (reason ? `Cancelled (${reason})` : 'Cancelled');
          target.orderStatus = cancelledStatus;

          if (this.currentOrder && this.currentOrder.passCode === target.passCode) {
            this.currentOrder = { ...this.currentOrder, orderStatus: cancelledStatus };
          }
          if (this.receiptOrder && this.receiptOrder.passCode === target.passCode) {
            this.receiptOrder = { ...this.receiptOrder, orderStatus: cancelledStatus };
          }

          this.logStaffActivity(
            'Order Cancelled',
            `Cancelled order ${target.passCode}${reason ? ` (${reason})` : ''} & restored stock`,
            target.passCode
          );

          this.loadOrders();
          this.loadInventory();
          this.broadcastSync('ORDERS_UPDATED');
          this.broadcastSync('STOCK_UPDATED');
          this.closeCancelOrderModal();
        },
        error: (err) => {
          this.cancellingOrder = false;
          this.cancelAuthError =
            err?.error?.message || 'Authorization failed. Check the Admin password and try again.';
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  // ==========================================
  // VOID ITEMS OR ENTIRE ORDER
  // ==========================================
  isOrderVoided(order: any): boolean {
    return (
      String(order?.orderStatus || '').toLowerCase().includes('void') ||
      String(order?.paymentStatus || '').toUpperCase() === 'VOIDED'
    );
  }

  openVoidOrderModal(order: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (!order?.passCode) return;

    this.ordersPendingVoid = [order];
    this.voidDraftItems = Array.isArray(order.items)
      ? order.items.map((line: any) => {
          const qty = Math.max(1, Number(line.qty ?? line.quantity) || 1);
          return {
            id: line.id,
            name: line.name,
            price: Number(line.price) || 0,
            originalQty: qty,
            remainingQty: qty,
            note: line.note || ''
          };
        })
      : [];

    this.voidAdminPassword = '';
    this.voidReasonInput = '';
    this.voidAuthError = '';
    this.voidingOrders = false;
    this.showVoidAuthModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeVoidOrderModal(): void {
    this.showVoidAuthModal = false;
    this.ordersPendingVoid = [];
    this.voidDraftItems = [];
    this.voidAdminPassword = '';
    this.voidReasonInput = '';
    this.voidAuthError = '';
    this.voidingOrders = false;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  adjustVoidItemQty(index: number, delta: number): void {
    const line = this.voidDraftItems[index];
    if (!line) return;
    line.remainingQty = Math.min(line.originalQty, Math.max(0, line.remainingQty + delta));
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  voidEntireItemLine(index: number): void {
    const line = this.voidDraftItems[index];
    if (!line) return;
    line.remainingQty = 0;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  restoreVoidItemLine(index: number): void {
    const line = this.voidDraftItems[index];
    if (!line) return;
    line.remainingQty = line.originalQty;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  markAllItemsForFullVoid(): void {
    this.voidDraftItems.forEach((line) => {
      line.remainingQty = 0;
    });
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  get hasVoidChanges(): boolean {
    if (this.voidDraftItems.length === 0) return true;
    return this.voidDraftItems.some((line) => line.remainingQty < line.originalQty);
  }

  get isFullVoidSelected(): boolean {
    if (this.voidDraftItems.length === 0) return true;
    return this.voidDraftItems.every((line) => line.remainingQty === 0);
  }

  get voidedAmountPreview(): number {
    return this.voidDraftItems.reduce(
      (sum, line) => sum + line.price * Math.max(0, line.originalQty - line.remainingQty),
      0
    );
  }

  get remainingOrderTotalPreview(): number {
    const target = this.ordersPendingVoid[0];
    if (!target) return 0;
    if (this.isFullVoidSelected) return 0;
    return Math.max(0, (Number(target.total) || 0) - this.voidedAmountPreview);
  }

  submitOrderVoid(): void {
    if (this.ordersPendingVoid.length === 0 || this.voidingOrders) return;

    if (!this.isAdminUser && !this.voidAdminPassword.trim()) {
      this.voidAuthError = 'Please enter an Admin password to authorize voiding.';
      this.cdr.markForCheck();
      this.cdr.detectChanges();
      return;
    }

    const target = this.ordersPendingVoid[0];
    const reason = this.voidReasonInput.trim();

    if (this.voidDraftItems.length > 0 && !this.hasVoidChanges) {
      this.voidAuthError = 'Select at least one item to void or click "Void Entire Order".';
      this.cdr.markForCheck();
      this.cdr.detectChanges();
      return;
    }

    this.voidingOrders = true;
    this.voidAuthError = '';

    if (this.voidDraftItems.length > 0 && !this.isFullVoidSelected) {
      const remainingItemsPayload = this.voidDraftItems
        .filter((line) => line.remainingQty > 0)
        .map((line) => ({
          id: line.id,
          name: line.name,
          price: line.price,
          quantity: line.remainingQty,
          subtotal: line.price * line.remainingQty,
          note: line.note || ''
        }));

      const voidedSummary = this.voidDraftItems
        .filter((line) => line.remainingQty < line.originalQty)
        .map((line) => `${line.originalQty - line.remainingQty}x ${line.name}`)
        .join(', ');

      const newTotal = this.remainingOrderTotalPreview;
      const notePrefix = target.customerNote ? `${target.customerNote} | ` : '';
      const updatedNote = `${notePrefix}[Voided: ${voidedSummary}${reason ? ` - ${reason}` : ''}]`;

      this.apiService
        .updateOrder(target.passCode, {
          items: remainingItemsPayload,
          total: newTotal,
          customer_note: updatedNote,
          role: this.isAdminUser ? 'admin' : 'staff',
          adminPassword: this.isAdminUser ? undefined : this.voidAdminPassword
        })
        .subscribe({
          next: () => {
            target.items = remainingItemsPayload.map((i) => ({
              id: i.id,
              name: i.name,
              qty: i.quantity,
              price: i.price,
              note: i.note
            }));
            target.total = newTotal;
            target.customerNote = updatedNote;

            if (this.currentOrder && this.currentOrder.passCode === target.passCode) {
              this.currentOrder = { ...target };
            }
            if (this.receiptOrder && this.receiptOrder.passCode === target.passCode) {
              this.receiptOrder = { ...target };
            }

            this.logStaffActivity(
              'Order Item Voided',
              `Voided [${voidedSummary}] from ${target.passCode}${reason ? ` (${reason})` : ''}`,
              target.passCode
            );

            this.loadOrders();
            this.loadInventory();
            this.broadcastSync('ORDERS_UPDATED');
            this.broadcastSync('STOCK_UPDATED');
            this.closeVoidOrderModal();
          },
          error: (err) => {
            this.voidingOrders = false;
            this.voidAuthError =
              err?.error?.message || 'Authorization failed. Check the Admin password and try again.';
            this.cdr.markForCheck();
            this.cdr.detectChanges();
          }
        });
      return;
    }

    const passCodes = this.ordersPendingVoid.map((o) => o.passCode);

    this.apiService
      .voidOrders(passCodes, {
        role: this.isAdminUser ? 'admin' : 'staff',
        adminPassword: this.isAdminUser ? undefined : this.voidAdminPassword,
        reason
      })
      .subscribe({
        next: (res: any) => {
          const voidedStatus = res?.orderStatus || (reason ? `Voided (${reason})` : 'Voided');
          const codeSet = new Set(passCodes);

          this.orders.forEach((o) => {
            if (codeSet.has(o.passCode)) {
              o.paymentStatus = 'VOIDED';
              o.orderStatus = voidedStatus;
            }
          });

          if (this.currentOrder && codeSet.has(this.currentOrder.passCode)) {
            this.currentOrder = {
              ...this.currentOrder,
              paymentStatus: 'VOIDED',
              orderStatus: voidedStatus
            };
          }
          if (this.receiptOrder && codeSet.has(this.receiptOrder.passCode)) {
            this.receiptOrder = {
              ...this.receiptOrder,
              paymentStatus: 'VOIDED',
              orderStatus: voidedStatus
            };
          }

          this.logStaffActivity(
            'Order Voided',
            `Voided entire order ${target.passCode}${reason ? ` (${reason})` : ''}`,
            target.passCode
          );

          this.loadOrders();
          this.loadInventory();
          this.broadcastSync('ORDERS_UPDATED');
          this.broadcastSync('STOCK_UPDATED');
          this.closeVoidOrderModal();
        },
        error: (err) => {
          this.voidingOrders = false;
          this.voidAuthError =
            err?.error?.message || 'Authorization failed. Check the Admin password and try again.';
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  // ==========================================
  // LIVE CAMERA & IMAGE QR SCANNING
  // ==========================================
  async toggleCamera(): Promise<void> {
    if (this.cameraScanning) {
      await this.stopCamera();
    } else {
      await this.startCamera();
    }
  }

  async startCamera(): Promise<void> {
    this.cameraError = '';
    this.lookupError = '';

    try {
      const devices = await Html5Qrcode.getCameras();
      if (!devices || devices.length === 0) {
        this.cameraError = 'No camera detected on this device. You can still upload a QR image or enter the Pass Code manually.';
        this.cdr.markForCheck();
        this.cdr.detectChanges();
        return;
      }

      this.cameras = devices;
      if (!this.selectedCameraId) {
        const backCam = devices.find((d) => /back|rear|environment/i.test(d.label));
        this.selectedCameraId = backCam ? backCam.id : devices[0].id;
      }

      this.cameraScanning = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();

      await new Promise((resolve) => setTimeout(resolve, 60));

      if (!this.html5QrCode) {
        this.html5QrCode = new Html5Qrcode('qr-reader');
      }

      await this.html5QrCode.start(
        this.selectedCameraId,
        {
          fps: 10,
          qrbox: { width: 230, height: 230 }
        },
        (decodedText: string) => {
          this.handleDecodedQrText(decodedText);
          this.stopCamera();
        },
        () => {}
      );
    } catch (err: any) {
      this.cameraScanning = false;
      this.cameraError =
        err?.message ||
        'Could not start camera. Allow camera permission in browser settings or use "Scan QR Image".';
    }

    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  async onCameraSelectionChange(): Promise<void> {
    if (this.cameraScanning) {
      await this.stopCamera();
      await this.startCamera();
    }
  }

  async stopCamera(): Promise<void> {
    if (this.html5QrCode && this.cameraScanning) {
      try {
        await this.html5QrCode.stop();
        await this.html5QrCode.clear();
      } catch {
        // Ignore stop errors
      }
    }
    this.cameraScanning = false;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  async onQrImageSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;

    this.cameraError = '';
    this.lookupError = '';

    try {
      if (this.cameraScanning) {
        await this.stopCamera();
      }
      if (!this.html5QrCode) {
        this.html5QrCode = new Html5Qrcode('qr-reader');
      }
      const decodedText = await this.html5QrCode.scanFile(file, true);
      this.handleDecodedQrText(decodedText);
    } catch {
      this.cameraError = 'Could not read a valid QR code from that image. Try a clearer image or enter the Pass Code manually.';
    } finally {
      input.value = '';
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }
  }

  private handleDecodedQrText(rawText: string): void {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return;

    let extractedCode = trimmed;
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        extractedCode = parsed.passCode || parsed.pass_code || parsed.queueNumber || parsed.queue_number || trimmed;
      } catch {
        extractedCode = trimmed;
      }
    }

    this.scannedCode = extractedCode;
    this.lookupQRCode();
  }

  // ==========================================
  // INVENTORY & STOCK MANAGEMENT (DB SYNCED)
  // ==========================================
  loadInventory(): void {
    this.apiService.getMenuItems().subscribe({
      next: (data: any) => {
        const list = Array.isArray(data) ? data : (data?.items || data?.data || []);
        this.menuItems = list.map((item: any) => ({
          ...item,
          stock: item.stock !== undefined && item.stock !== null ? Number(item.stock) : 50
        }));
        this.menuItems.forEach((item) => {
          const key = this.getStockKey(item);
          if (this.stockRestockAmount[key] === undefined) {
            this.stockRestockAmount[key] = 10;
          }
        });
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        if (this.menuItems.length === 0) {
          this.menuItems = [
            { id: 1, name: 'Big Mc Burger', category: 'burgers & sandwiches', price: 179, stock: 45, image_url: '' },
            { id: 2, name: 'Cheeseburger Deluxe', category: 'burgers & sandwiches', price: 119, stock: 5, image_url: '' },
            { id: 3, name: 'Crispy Fries (Large)', category: 'fries & sides', price: 75, stock: 0, image_url: '' }
          ];
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  getStockKey(item: any): string {
    return String(item?.id ?? item?.name ?? '');
  }

  getItemStock(item: any): number {
    if (item && typeof item.stock === 'number' && !Number.isNaN(item.stock)) {
      return Math.max(0, item.stock);
    }
    const found = this.menuItems.find(
      (m) =>
        (item?.id !== undefined && String(m.id) === String(item.id)) ||
        String(m.name || '').toLowerCase() === String(item?.name || '').toLowerCase()
    );
    return found ? Math.max(0, Number(found.stock) || 0) : 0;
  }

  isItemOutOfStock(item: any): boolean {
    return this.getItemStock(item) <= 0;
  }

  canAddMoreToCart(item: any): boolean {
    const available = this.getItemStock(item);
    if (available <= 0) return false;
    const inCart = this.counterCart.find((c) => String(c.id) === String(item.id));
    const currentQty = inCart ? inCart.quantity : 0;
    return currentQty < available;
  }

  get lowStockCount(): number {
    return this.menuItems.filter((i) => {
      const s = this.getItemStock(i);
      return s > 0 && s <= 5;
    }).length;
  }

  get outOfStockCount(): number {
    return this.menuItems.filter((i) => this.getItemStock(i) <= 0).length;
  }

  get filteredStockItems(): any[] {
    const q = this.stockSearchQuery.trim().toLowerCase();
    return this.menuItems.filter((item) => {
      const s = this.getItemStock(item);
      const matchesFilter =
        this.stockFilter === 'all' ||
        (this.stockFilter === 'low' && s > 0 && s <= 5) ||
        (this.stockFilter === 'out' && s <= 0);
      const matchesQuery =
        !q ||
        String(item.name || '').toLowerCase().includes(q) ||
        String(item.category || '').toLowerCase().includes(q);
      return matchesFilter && matchesQuery;
    });
  }

  adjustStock(item: any, delta: number): void {
    if (!this.isAdminUser || !item?.id) return;
    const nextStock = Math.max(0, this.getItemStock(item) + delta);
    this.persistStockChange(item, nextStock);
  }

  applyRestockAmount(item: any): void {
    if (!this.isAdminUser || !item?.id) return;
    const key = this.getStockKey(item);
    const addQty = Math.max(1, Number(this.stockRestockAmount[key]) || 0);
    const nextStock = this.getItemStock(item) + addQty;
    this.persistStockChange(item, nextStock);
  }

  private persistStockChange(item: any, nextStock: number): void {
    const status = nextStock <= 0 ? 'Out of Stock' : nextStock <= 10 ? 'Low Stock' : 'In Stock';
    item.stock = nextStock;
    item.status = status;

    this.apiService
      .updateMenuItem(item.id, {
        name: item.name,
        category: item.category,
        description: item.description || '',
        price: Number(item.price) || 0,
        stock: nextStock,
        status,
        image_url: item.image_url || ''
      })
      .subscribe({
        next: () => {
          this.stockStatusMessage = `Updated "${item.name}" stock to ${nextStock} units.`;
          this.logStaffActivity('Inventory Updated', `Updated "${item.name}" stock to ${nextStock} (${status})`);
          this.broadcastSync('STOCK_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
        error: () => {
          this.stockStatusMessage = `Updated "${item.name}" locally; check backend connection.`;
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  get kioskCategories(): string[] {
    const unique = new Set<string>(['All']);
    this.menuItems.forEach((item) => {
      if (item.category) unique.add(item.category);
    });
    return Array.from(unique);
  }

  get filteredKioskItems(): any[] {
    const q = this.kioskSearchQuery.trim().toLowerCase();
    return this.menuItems.filter((item) => {
      const matchesCat =
        this.selectedKioskCategory === 'All' || item.category === this.selectedKioskCategory;
      const matchesQuery =
        !q ||
        String(item.name || '').toLowerCase().includes(q) ||
        String(item.category || '').toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }

  refreshCounterQueueNumber(): void {
    const randomNum = Math.floor(100 + Math.random() * 900);
    this.counterQueueNumber = `#${randomNum}`;
  }

  addItemToCounterCart(item: any): void {
    this.counterOrderError = '';
    const available = this.getItemStock(item);
    if (available <= 0) {
      this.counterOrderError = `${item.name} is currently out of stock.`;
      return;
    }

    const existing = this.counterCart.find((line) => String(line.id) === String(item.id));
    if (existing) {
      if (existing.quantity >= available) {
        this.counterOrderError = `Only ${available} left in stock for ${item.name}.`;
        return;
      }
      existing.quantity += 1;
    } else {
      this.counterCart.push({
        id: item.id,
        name: item.name,
        price: Number(item.price) || 0,
        quantity: 1,
        image_url: item.image_url || ''
      });
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  increaseCounterQty(line: CounterCartLine): void {
    const available = this.getItemStock(line);
    if (line.quantity >= available) {
      this.counterOrderError = `Only ${available} left in stock for ${line.name}.`;
      return;
    }
    this.counterOrderError = '';
    line.quantity += 1;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  decreaseCounterQty(line: CounterCartLine): void {
    this.counterOrderError = '';
    if (line.quantity > 1) {
      line.quantity -= 1;
    } else {
      this.removeItemFromCounterCart(line);
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  removeItemFromCounterCart(line: CounterCartLine): void {
    this.counterCart = this.counterCart.filter((item) => String(item.id) !== String(line.id));
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  clearCounterCart(): void {
    this.counterCart = [];
    this.counterOrderError = '';
    this.counterOrderSuccess = '';
    this.xenditCheckoutUrl = '';
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  getCounterSubtotal(): number {
    return this.counterCart.reduce((sum, line) => sum + line.price * line.quantity, 0);
  }

  private generatePassCode(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `MHK-${y}${m}${d}-${rand}`;
  }

  private deductStockForCartLines(lines: CounterCartLine[]): void {
    lines.forEach((line) => {
      const menuItem = this.menuItems.find((m) => String(m.id) === String(line.id));
      if (menuItem) {
        const nextStock = Math.max(0, this.getItemStock(menuItem) - line.quantity);
        menuItem.stock = nextStock;
        menuItem.status = nextStock <= 0 ? 'Out of Stock' : nextStock <= 10 ? 'Low Stock' : 'In Stock';
        this.apiService
          .updateMenuItem(menuItem.id, {
            name: menuItem.name,
            category: menuItem.category,
            description: menuItem.description || '',
            price: Number(menuItem.price) || 0,
            stock: nextStock,
            status: menuItem.status,
            image_url: menuItem.image_url || ''
          })
          .subscribe({ error: () => {} });
      }
    });
    this.broadcastSync('STOCK_UPDATED');
  }

  placeCounterOrder(autoPrint: boolean = false): void {
    if (this.counterCart.length === 0 || this.submittingCounterOrder) return;

    for (const line of this.counterCart) {
      const available = this.getItemStock(line);
      if (available <= 0) {
        this.counterOrderError = `${line.name} is out of stock. Remove it before placing the order.`;
        return;
      }
      if (line.quantity > available) {
        this.counterOrderError = `Only ${available} left for ${line.name}. Adjust quantity first.`;
        return;
      }
    }

    this.submittingCounterOrder = true;
    this.counterOrderError = '';
    this.counterOrderSuccess = '';
    this.xenditCheckoutUrl = '';

    const passCode = this.generatePassCode();
    const queueNumber = (this.counterQueueNumber || '').trim() || `#${Math.floor(100 + Math.random() * 900)}`;
    const diningLabel = this.counterDiningOption === 'dine-in' ? 'Dine-In' : 'Take-Out';
    const rawCustomer = this.counterCustomerName.trim() || 'Walk-In Customer';
    const customerNameWithDining = `${rawCustomer} (${diningLabel})`;
    const total = this.getCounterSubtotal();
    const isCash = this.counterPaymentOption === 'cash';

    const itemsPayload = this.counterCart.map((line) => ({
      id: line.id,
      name: line.name,
      price: line.price,
      quantity: line.quantity,
      subtotal: line.price * line.quantity
    }));

    const orderPayload = {
      passCode,
      queueNumber,
      customerName: customerNameWithDining,
      diningOption: this.counterDiningOption,
      items: itemsPayload,
      total,
      paymentMethod: this.counterPaymentOption,
      paymentStatus: isCash ? 'PAID' : 'UNPAID',
      orderStatus: isCash ? 'Paid • Cooking Now' : 'Awaiting Xendit Payment',
      estimatedPickupMinutes: isCash ? 12 : 0
    };

    const cartSnapshot = [...this.counterCart];

    this.apiService.createOrder(orderPayload).subscribe({
      next: () => {
        this.deductStockForCartLines(cartSnapshot);
        const createdNormalized = this.normalizeOrder({
          ...orderPayload,
          created_at: new Date().toISOString()
        });
        this.orders.unshift(createdNormalized);
        this.currentOrder = createdNormalized;
        this.receiptOrder = createdNormalized;
        this.broadcastSync('ORDERS_UPDATED');

        this.logStaffActivity(
          'Counter Order Created',
          `Created counter order ${passCode} (${queueNumber} • ${diningLabel} • ₱${total})`,
          passCode
        );

        if (!isCash) {
          this.apiService
            .createXenditPayment({
              externalId: passCode,
              amount: total,
              customerName: rawCustomer,
              paymentMethod: this.counterPaymentOption,
              description: `Mr. Hungry Kitchen Counter Order (${queueNumber} • ${diningLabel})`
            })
            .subscribe({
              next: (xRes: any) => {
                this.submittingCounterOrder = false;
                const checkoutUrl = xRes?.invoiceUrl || xRes?.invoice_url || xRes?.checkoutUrl || '';
                this.xenditCheckoutUrl = checkoutUrl;
                this.counterOrderSuccess = checkoutUrl
                  ? `Xendit payment link ready for ${passCode} (${queueNumber})!`
                  : `Order ${passCode} (${queueNumber}) created. Complete Xendit payment to start cooking.`;

                this.counterCart = [];
                this.counterCustomerName = '';
                this.refreshCounterQueueNumber();

                if (checkoutUrl) {
                  window.open(checkoutUrl, '_blank', 'noopener,noreferrer');
                }
                if (autoPrint) {
                  this.printReceipt(createdNormalized);
                }
                this.cdr.markForCheck();
                this.cdr.detectChanges();
              },
              error: () => {
                this.submittingCounterOrder = false;
                this.counterOrderSuccess = `Order ${passCode} (${queueNumber}) saved in Upcoming Orders (awaiting Xendit payment).`;
                this.counterCart = [];
                this.counterCustomerName = '';
                this.refreshCounterQueueNumber();
                if (autoPrint) {
                  this.printReceipt(createdNormalized);
                }
                this.cdr.markForCheck();
                this.cdr.detectChanges();
              }
            });
        } else {
          this.submittingCounterOrder = false;
          this.counterOrderSuccess = `Paid cash order ${passCode} (${queueNumber} • ${diningLabel}) created & sent to kitchen!`;
          this.counterCart = [];
          this.counterCustomerName = '';
          this.refreshCounterQueueNumber();

          if (autoPrint) {
            this.printReceipt(createdNormalized);
          }

          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      },
      error: () => {
        this.deductStockForCartLines(cartSnapshot);
        const localSaved = this.normalizeOrder({
          ...orderPayload,
          created_at: new Date().toISOString()
        });
        this.orders.unshift(localSaved);
        this.currentOrder = localSaved;
        this.receiptOrder = localSaved;
        this.submittingCounterOrder = false;
        this.counterOrderSuccess = `Counter order ${passCode} (${queueNumber} • ${diningLabel}) saved locally.`;
        this.counterCart = [];
        this.counterCustomerName = '';
        this.refreshCounterQueueNumber();

        if (autoPrint) {
          this.printReceipt(localSaved);
        }

        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  // ==========================================
  // GROUPED ORDER VIEWS
  // ==========================================
  get upcomingOrders(): any[] {
    return this.orders.filter((ord) => {
      const status = String(ord.orderStatus || '').toLowerCase();
      const isCompleted = status.includes('completed') || status.includes('claimed');
      const isCancelledOrVoided = status.includes('cancel') || status.includes('void');
      return !isCompleted && !isCancelledOrVoided && ord.paymentStatus !== 'PAID';
    });
  }

  get pendingOrders(): any[] {
    return this.orders.filter((ord) => {
      const status = String(ord.orderStatus || '').toLowerCase();
      const isCompleted = status.includes('completed') || status.includes('claimed');
      const isCancelledOrVoided = status.includes('cancel') || status.includes('void');
      return !isCompleted && !isCancelledOrVoided && ord.paymentStatus === 'PAID';
    });
  }

  get completedOrders(): any[] {
    return this.orders
      .filter((ord) => {
        const status = String(ord.orderStatus || '').toLowerCase();
        return (
          status.includes('completed') ||
          status.includes('claimed') ||
          status.includes('cancel') ||
          status.includes('void')
        );
      })
      .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  }

  get completedMonthOptions(): Array<{ key: string; label: string; count: number }> {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const ord of this.completedOrders) {
      const existing = map.get(ord.monthKey);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(ord.monthKey, {
          key: ord.monthKey,
          label: ord.monthLabel,
          count: 1
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }

  get completedGroupedByMonthAndDate(): CompletedMonthGroup[] {
    const source =
      this.selectedCompletedMonth === 'all'
        ? this.completedOrders
        : this.completedOrders.filter((o) => o.monthKey === this.selectedCompletedMonth);

    const monthMap = new Map<string, CompletedMonthGroup>();

    for (const ord of source) {
      let mGroup = monthMap.get(ord.monthKey);
      if (!mGroup) {
        mGroup = {
          monthKey: ord.monthKey,
          monthLabel: ord.monthLabel,
          count: 0,
          totalAmount: 0,
          dateGroups: []
        };
        monthMap.set(ord.monthKey, mGroup);
      }

      const statusLower = String(ord.orderStatus || '').toLowerCase();
      const isExcluded = statusLower.includes('cancel') || statusLower.includes('void');
      mGroup.count += 1;
      if (!isExcluded) {
        mGroup.totalAmount += Number(ord.total) || 0;
      }

      let dGroup = mGroup.dateGroups.find((d) => d.dateKey === ord.dateKey);
      if (!dGroup) {
        dGroup = {
          dateKey: ord.dateKey,
          dateLabel: ord.dateLabel,
          count: 0,
          totalAmount: 0,
          orders: []
        };
        mGroup.dateGroups.push(dGroup);
      }

      dGroup.count += 1;
      if (!isExcluded) {
        dGroup.totalAmount += Number(ord.total) || 0;
      }
      dGroup.orders.push(ord);
    }

    const result = Array.from(monthMap.values()).sort((a, b) =>
      b.monthKey.localeCompare(a.monthKey)
    );
    result.forEach((m) => {
      m.dateGroups.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
      m.dateGroups.forEach((d) => {
        d.orders.sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
      });
    });

    return result;
  }

  private normalizeOrder(ord: any) {
    const rawItems = ord.items || ord.items_json || [];
    const parsedItems = Array.isArray(rawItems)
      ? rawItems.map((i: any) => ({
          id: i.id,
          name: i.name,
          qty: Number(i.quantity ?? i.qty) || 1,
          price: Number(i.price) || 0,
          note: String(i.note || '').trim()
        }))
      : [];

    const explicitNote = String(ord.customer_note ?? ord.customerNote ?? '').trim();
    const derivedNote = parsedItems
      .filter((i: any) => i.note)
      .map((i: any) => `${i.name}: ${i.note}`)
      .join(' | ');
    const customerNote = explicitNote || derivedNote;

    const rawCustomer = String(ord.customer_name || ord.customerName || ord.customer || 'Guest');
    let diningLabel = 'Dine-In';
    if (ord.diningOption === 'take-out' || /\(take-?out\)/i.test(rawCustomer)) {
      diningLabel = 'Take-Out';
    } else if (ord.diningOption === 'dine-in' || /\(dine-?in\)/i.test(rawCustomer)) {
      diningLabel = 'Dine-In';
    }

    const parsedDate = ord.created_at ? new Date(ord.created_at) : new Date();
    const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

    const year = safeDate.getFullYear();
    const monthNum = String(safeDate.getMonth() + 1).padStart(2, '0');
    const dayNum = String(safeDate.getDate()).padStart(2, '0');
    const monthKey = `${year}-${monthNum}`;
    const dateKey = `${year}-${monthNum}-${dayNum}`;
    const monthLabel = safeDate.toLocaleDateString([], { month: 'long', year: 'numeric' });
    const dateLabel = safeDate.toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });

    return {
      passCode: ord.pass_code || ord.passCode || ord.id,
      queueNumber: ord.queue_number || ord.queueNumber || '#000',
      customer: rawCustomer,
      customerNote,
      diningLabel,
      items: parsedItems,
      total: Number(ord.total) || 0,
      paymentMethod: ord.payment_method || ord.paymentMethod || 'cash',
      paymentStatus: ord.payment_status || ord.paymentStatus || 'UNPAID',
      orderStatus: ord.order_status || ord.orderStatus || 'Awaiting Counter Payment',
      time: safeDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      dateLabel,
      dateKey,
      monthLabel,
      monthKey,
      timestampMs: safeDate.getTime()
    };
  }

  loadOrders(): void {
    this.apiService.getOrders({ role: 'staff' }).subscribe({
      next: (data: any) => {
        const list = Array.isArray(data) ? data : (data?.orders || data?.data || []);
        this.orders = list.map((ord: any) => this.normalizeOrder(ord));
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        const localPasses = JSON.parse(localStorage.getItem('mrHungryQrPasses') || '[]');
        this.orders = localPasses.map((p: any) => this.normalizeOrder(p));
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  lookupQRCode(): void {
    this.lookupError = '';
    const query = this.scannedCode.trim();
    if (!query) return;

    this.apiService.getOrders({ passCode: query, role: 'staff' }).subscribe({
      next: (data: any) => {
        const list = Array.isArray(data) ? data : (data?.orders || data?.data || []);
        if (list.length > 0) {
          this.currentOrder = this.normalizeOrder(list[0]);
          this.receiptOrder = this.currentOrder;
          this.logStaffActivity('QR Scanned', `Scanned & loaded order ${this.currentOrder.passCode}`, this.currentOrder.passCode);
        } else {
          this.fallbackLocalLookup(query);
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        this.fallbackLocalLookup(query);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  private fallbackLocalLookup(query: string): void {
    const q = query.toLowerCase();
    const found = this.orders.find(
      (o) =>
        String(o.passCode).toLowerCase() === q ||
        String(o.queueNumber).toLowerCase() === q ||
        String(o.queueNumber).replace('#', '').toLowerCase() === q.replace('#', '')
    );

    if (found) {
      this.currentOrder = found;
      this.receiptOrder = found;
    } else {
      this.currentOrder = null;
      this.lookupError = `No order found matching "${this.scannedCode}". Verify the QR pass or queue number.`;
    }
  }

  processPayment(order: any): void {
    if (!order?.passCode) return;

    this.apiService
      .updateOrderStatus(order.passCode, {
        payment_status: 'PAID',
        order_status: 'Paid • Cooking Now',
        estimated_pickup_minutes: 12
      })
      .subscribe({
        next: () => {
          order.paymentStatus = 'PAID';
          order.orderStatus = 'Paid • Cooking Now';
          this.receiptOrder = order;
          this.logStaffActivity(
            'Order Status Updated',
            `Confirmed payment for ${order.passCode} & set status to "Paid • Cooking Now"`,
            order.passCode
          );
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
        error: () => {
          order.paymentStatus = 'PAID';
          order.orderStatus = 'Paid • Cooking Now';
          this.receiptOrder = order;
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  markReadyForPickup(order: any): void {
    if (!order?.passCode) return;

    this.apiService
      .updateOrderStatus(order.passCode, {
        order_status: 'Ready for Pickup',
        estimated_pickup_minutes: 0
      })
      .subscribe({
        next: () => {
          order.orderStatus = 'Ready for Pickup';
          this.receiptOrder = order;
          this.logStaffActivity(
            'Order Status Updated',
            `Marked ${order.passCode} as "Ready for Pickup"`,
            order.passCode
          );
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
        error: () => {
          order.orderStatus = 'Ready for Pickup';
          this.receiptOrder = order;
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  markCompleted(order: any): void {
    if (!order?.passCode) return;

    this.apiService
      .updateOrderStatus(order.passCode, {
        order_status: 'Completed / Claimed'
      })
      .subscribe({
        next: () => {
          order.orderStatus = 'Completed / Claimed';
          this.receiptOrder = order;
          this.logStaffActivity(
            'Order Status Updated',
            `Marked ${order.passCode} as "Completed / Claimed"`,
            order.passCode
          );
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
        error: () => {
          order.orderStatus = 'Completed / Claimed';
          this.receiptOrder = order;
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  printReceipt(order?: any): void {
    if (order) {
      this.receiptOrder = order;
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
    setTimeout(() => {
      window.print();
    }, 50);
  }
}