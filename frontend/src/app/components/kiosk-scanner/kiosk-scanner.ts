import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink, Router, ActivatedRoute } from '@angular/router';
import { Html5Qrcode, CameraDevice } from 'html5-qrcode';
import { ApiService } from '../../services/api.service';

export type StaffDiningOption = 'dine-in' | 'take-out';
export type StaffPaymentOption = 'cash' | 'gcash' | 'maya' | 'card';

export interface CounterCartItem {
  id: any;
  name: string;
  category?: string;
  image_url?: string;
  price: number;
  quantity: number;
}

export interface CompletedDateGroup {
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
  dateGroups: CompletedDateGroup[];
}

const SYNC_CHANNEL_NAME = 'mr_hungry_sync';
const LAST_SYNC_STORAGE_KEY = 'mrHungryLastSync';

@Component({
  selector: 'app-kiosk-scanner',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './kiosk-scanner.html',
  styleUrl: './kiosk-scanner.css'
})
export class KioskScanner implements OnInit, OnDestroy {
  activeTab: 'scanner' | 'kiosk' | 'orders' | 'stocks' = 'scanner';

  isLoading: boolean = true;
  currentLoadingMessage: string = 'Synchronizing MySQL catalog & terminal sessions...';
  private messageInterval: any;

  currentUser: any = null;
  isAdminUser: boolean = false;
  isStaffUser: boolean = false;

  // Cross-tab & Admin/Staff sync state
  private syncChannel: BroadcastChannel | null = null;
  private pollTimer: any = null;
  private handleStorageSyncBound = (event: StorageEvent) => {
    if (event.key !== LAST_SYNC_STORAGE_KEY || !event.newValue) return;
    try {
      const payload = JSON.parse(event.newValue);
      if (!payload || payload.source === 'kiosk') return;
      this.handleIncomingSyncEvent(payload.type);
    } catch {}
  };

  // html5-qrcode camera & file scan state
  private html5QrCode: Html5Qrcode | null = null;
  private scanHandled: boolean = false;
  cameras: CameraDevice[] = [];
  selectedCameraId: string = '';
  cameraScanning: boolean = false;
  cameraError: string = '';

  scannedCode: string = '';
  lookupError: string = '';
  currentOrder: any = null;

  menuItems: any[] = [];
  orders: any[] = [];
  private deductedOrderCodes: Set<string> = new Set<string>();

  // Completed Orders Month Filter ('all' or 'YYYY-MM')
  selectedCompletedMonth: string = 'all';

  // Stocks Tab State
  stockSearchQuery: string = '';
  stockFilter: 'all' | 'low' | 'out' = 'all';
  stockRestockAmount: { [key: string]: number } = {};
  stockStatusMessage: string = '';

  // Staff Over-the-Counter Kiosk State (No QR required)
  kioskCategories: string[] = [
    'all',
    'rice meals',
    'pasta',
    'fries & sides',
    'burgers & sandwiches',
    'drinks',
    'desserts'
  ];
  selectedKioskCategory: string = 'all';
  kioskSearchQuery: string = '';
  counterCart: CounterCartItem[] = [];
  counterCustomerName: string = 'Walk-In Customer';
  counterDiningOption: StaffDiningOption = 'dine-in';
  counterPaymentOption: StaffPaymentOption = 'cash';
  counterQueueNumber: string = '';
  submittingCounterOrder: boolean = false;
  counterOrderError: string = '';
  counterOrderSuccess: string = '';
  xenditCheckoutUrl: string = '';

  private readonly pendingXenditStorageKey = 'mrHungryPendingXendit';
  private pendingXenditInvoiceId: string = '';
  private pendingXenditPassCode: string = '';
  private handleWindowFocusBound = () => {
    this.checkPendingXenditPayment();
    this.loadOrders();
    this.loadInventory();
  };

  // Receipt / Order card state (used for both cash and cashless orders)
  receiptOrder: any = null;

  constructor(
    private apiService: ApiService,
    private router: Router,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.startLoadingMessages();
    this.counterQueueNumber = this.generateQueueNumber();
    this.restorePendingXendit();

    setTimeout(() => {
      this.isLoading = false;
      this.stopLoadingMessages();
      this.cdr.detectChanges();
    }, 1200);

    const sessionData = localStorage.getItem('currentUser');
    if (sessionData) {
      try {
        const user = JSON.parse(sessionData);
        this.currentUser = user;
        const normalizedRole = String(user?.role || '').toLowerCase().trim();
        this.isAdminUser = normalizedRole === 'admin';
        this.isStaffUser = normalizedRole === 'staff';
      } catch {
        this.currentUser = null;
        this.isAdminUser = false;
        this.isStaffUser = false;
      }
    }

    this.setupRealtimeSync();
    window.addEventListener('focus', this.handleWindowFocusBound);
    window.addEventListener('storage', this.handleStorageSyncBound);
    document.addEventListener('visibilitychange', this.handleWindowFocusBound);

    this.loadCameras();
    this.loadInventory();
    this.loadOrders();
    this.handleXenditQueryReturn();
    this.checkPendingXenditPayment();
  }

  async ngOnDestroy(): Promise<void> {
    window.removeEventListener('focus', this.handleWindowFocusBound);
    window.removeEventListener('storage', this.handleStorageSyncBound);
    document.removeEventListener('visibilitychange', this.handleWindowFocusBound);
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.syncChannel) {
      this.syncChannel.close();
      this.syncChannel = null;
    }
    await this.stopCamera();
    this.stopLoadingMessages();
  }

  private handleIncomingSyncEvent(type?: string): void {
    if (type === 'ORDERS_UPDATED') {
      this.loadOrders();
      if (this.currentOrder?.passCode) {
        this.refreshActiveScannedOrder(this.currentOrder.passCode);
      }
    } else if (type === 'STOCK_UPDATED' || type === 'CATALOG_UPDATED') {
      this.loadInventory();
    } else {
      this.loadOrders();
      this.loadInventory();
    }
  }

  private setupRealtimeSync(): void {
    if (typeof BroadcastChannel !== 'undefined') {
      this.syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      this.syncChannel.onmessage = (event: MessageEvent) => {
        const msg = event?.data;
        if (!msg || msg.source === 'kiosk') return;
        this.handleIncomingSyncEvent(msg.type);
      };
    }

    this.pollTimer = setInterval(() => {
      if (document.hidden) return;
      this.loadOrders();
      this.loadInventory();
    }, 8000);
  }

  private broadcastSync(type: 'ORDERS_UPDATED' | 'STOCK_UPDATED' | 'CATALOG_UPDATED'): void {
    if (this.syncChannel) {
      this.syncChannel.postMessage({ type, source: 'kiosk', at: Date.now() });
    }
    try {
      localStorage.setItem(
        LAST_SYNC_STORAGE_KEY,
        JSON.stringify({ type, source: 'kiosk', at: Date.now() })
      );
    } catch {}
  }

  private refreshActiveScannedOrder(passCode: string): void {
    this.apiService.getOrders({ passCode }).subscribe({
      next: (rows: any) => {
        const list = Array.isArray(rows) ? rows : (rows?.orders || rows?.data || []);
        if (list.length > 0) {
          const updated = this.normalizeOrderRow(list[0]);
          if (this.currentOrder?.passCode === passCode) {
            this.currentOrder = updated;
          }
          if (this.receiptOrder?.passCode === passCode) {
            this.receiptOrder = updated;
          }
          this.cdr.detectChanges();
        }
      },
      error: () => {}
    });
  }

  private savePendingXendit(invoiceId: string, passCode: string): void {
    this.pendingXenditInvoiceId = invoiceId;
    this.pendingXenditPassCode = passCode;
    try {
      localStorage.setItem(
        this.pendingXenditStorageKey,
        JSON.stringify({ invoiceId, passCode })
      );
    } catch {}
  }

  private restorePendingXendit(): void {
    try {
      const raw = localStorage.getItem(this.pendingXenditStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      this.pendingXenditInvoiceId = String(parsed?.invoiceId || '');
      this.pendingXenditPassCode = String(parsed?.passCode || '');
    } catch {}
  }

  private clearPendingXendit(): void {
    this.pendingXenditInvoiceId = '';
    this.pendingXenditPassCode = '';
    try {
      localStorage.removeItem(this.pendingXenditStorageKey);
    } catch {}
  }

  private handleXenditQueryReturn(): void {
    const queryParams = this.route.snapshot.queryParamMap;
    const status = String(queryParams.get('xendit_status') || '').toLowerCase().trim();
    const passCode = String(queryParams.get('passCode') || '').trim();

    if (!status && !passCode) return;

    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {},
      replaceUrl: true
    });

    const targetCode = passCode || this.pendingXenditPassCode;

    if (status === 'paid' && targetCode) {
      this.activeTab = 'scanner';
      this.scannedCode = targetCode;
      this.xenditCheckoutUrl = '';
      this.clearPendingXendit();
      this.counterOrderError = '';

      this.apiService
        .updateOrderStatus(targetCode, {
          payment_status: 'PAID',
          order_status: 'Paid • Cooking Now',
          estimated_pickup_minutes: 12
        })
        .subscribe({
          next: () => {
            this.counterOrderSuccess = `Xendit payment completed for ${targetCode}. Order is now Paid • Cooking Now.`;
            this.broadcastSync('ORDERS_UPDATED');
            this.apiService.getOrders({ passCode: targetCode }).subscribe({
              next: (rows: any) => {
                const list = Array.isArray(rows) ? rows : (rows?.orders || rows?.data || []);
                if (list.length > 0) {
                  const normalized = this.normalizeOrderRow(list[0]);
                  normalized.paymentStatus = 'PAID';
                  normalized.orderStatus = 'Paid • Cooking Now';
                  this.currentOrder = normalized;
                  this.receiptOrder = normalized;
                }
                this.loadOrders();
                this.cdr.detectChanges();
              },
              error: () => {
                this.loadOrders();
                this.cdr.detectChanges();
              }
            });
          },
          error: () => {
            this.counterOrderSuccess = `Xendit payment completed for ${targetCode}.`;
            this.loadOrders();
            this.cdr.detectChanges();
          }
        });
    } else if (status === 'failed' && targetCode) {
      this.activeTab = 'kiosk';
      this.counterOrderError = `Xendit payment was not completed for ${targetCode}.`;
      this.cdr.detectChanges();
    }
  }

  checkPendingXenditPayment(): void {
    if (document.hidden || !this.pendingXenditInvoiceId) return;

    const invoiceId = this.pendingXenditInvoiceId;
    const passCode = this.pendingXenditPassCode;

    this.apiService.checkXenditInvoice(invoiceId).subscribe({
      next: (res: any) => {
        if (res?.paid) {
          this.clearPendingXendit();
          this.xenditCheckoutUrl = '';
          this.counterOrderError = '';

          const targetPassCode = res?.externalId || passCode;
          const matchedOrder = this.orders.find(o => o.passCode === targetPassCode);
          if (matchedOrder) {
            this.applyOrderPatchLocal(matchedOrder, {
              paymentStatus: 'PAID',
              orderStatus: 'Paid • Cooking Now',
              estimatedPickupMinutes: 12
            });
            this.activeTab = 'scanner';
            this.scannedCode = targetPassCode;
            this.currentOrder = { ...matchedOrder };
            this.receiptOrder = { ...matchedOrder };
          }
          this.counterOrderSuccess = `Payment confirmed via Xendit for ${targetPassCode}.`;
          this.broadcastSync('ORDERS_UPDATED');
          this.loadOrders();
          this.cdr.detectChanges();
        }
      },
      error: (err: any) => {
        console.error('Failed to verify pending Xendit invoice:', err);
      }
    });
  }

  goToStaffDashboard(): void {
    if (!this.isStaffUser && !this.isAdminUser) {
      return;
    }
    this.router.navigate(['/kiosk']);
  }

  async openOwnKiosk(): Promise<void> {
    await this.onSelectTab('kiosk');
  }

  logout(): void {
    localStorage.removeItem('currentUser');
    this.clearPendingXendit();
    this.currentUser = null;
    this.isAdminUser = false;
    this.isStaffUser = false;
    this.router.navigate(['/login']);
  }

  private async loadCameras(): Promise<void> {
    try {
      const devices = await Html5Qrcode.getCameras();
      this.cameras = Array.isArray(devices) ? devices : [];
      if (this.cameras.length > 0 && !this.selectedCameraId) {
        const backCam = this.cameras.find(c => /back|rear|environment/i.test(c.label));
        this.selectedCameraId = (backCam || this.cameras[0]).id;
      }
      this.cdr.detectChanges();
    } catch {
      this.cameras = [];
    }
  }

  async onCameraSelectionChange(): Promise<void> {
    if (this.cameraScanning) {
      await this.stopCamera();
      await this.startCamera();
    }
  }

  async onSelectTab(tab: 'scanner' | 'kiosk' | 'orders' | 'stocks'): Promise<void> {
    if (tab !== 'scanner' && this.cameraScanning) {
      await this.stopCamera();
    }
    this.activeTab = tab;
    this.stockStatusMessage = '';
    if (tab === 'kiosk' || tab === 'stocks') {
      this.loadInventory();
      if (tab === 'kiosk' && !this.counterQueueNumber) {
        this.counterQueueNumber = this.generateQueueNumber();
      }
    } else if (tab === 'orders') {
      this.loadOrders();
    }
    this.cdr.detectChanges();
  }

  startLoadingMessages(): void {
    const messages = [
      'Synchronizing MySQL catalog & terminal sessions...',
      'Connecting to staff queue terminal...',
      'Loading active QR passes...'
    ];
    let index = 0;
    this.messageInterval = setInterval(() => {
      index = (index + 1) % messages.length;
      this.currentLoadingMessage = messages[index];
      this.cdr.detectChanges();
    }, 500);
  }

  stopLoadingMessages(): void {
    if (this.messageInterval) {
      clearInterval(this.messageInterval);
    }
  }

  private ensureQrReaderInstance(): Html5Qrcode {
    if (!this.html5QrCode) {
      this.html5QrCode = new Html5Qrcode('qr-reader');
    }
    return this.html5QrCode;
  }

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
    this.scanHandled = false;

    try {
      if (this.cameras.length === 0) {
        await this.loadCameras();
      }

      this.cameraScanning = true;
      this.cdr.detectChanges();

      await new Promise(resolve => setTimeout(resolve, 60));

      const qrScanner = this.ensureQrReaderInstance();
      const cameraConfig: MediaTrackConstraints | string =
        this.selectedCameraId || { facingMode: 'environment' };

      await qrScanner.start(
        cameraConfig,
        {
          fps: 15
        },
        async (decodedText: string) => {
          if (this.scanHandled) return;
          this.scanHandled = true;

          this.scannedCode = this.extractPassCodeFromScan(decodedText);
          await this.stopCamera();
          this.lookupQRCode();
          this.cdr.detectChanges();
        },
        () => {}
      );
    } catch (err: any) {
      console.error('Failed to start QR camera:', err);
      this.cameraScanning = false;
      this.cameraError =
        'Unable to start camera. Check camera permissions, select another camera, scan a QR image file, or enter the Pass Code manually.';
      this.cdr.detectChanges();
    }
  }

  async stopCamera(): Promise<void> {
    if (this.html5QrCode && this.cameraScanning) {
      try {
        await this.html5QrCode.stop();
        this.html5QrCode.clear();
      } catch (err) {
        console.error('Error stopping QR camera:', err);
      }
    }
    this.cameraScanning = false;
    this.cdr.detectChanges();
  }

  async onQrImageSelected(event: any): Promise<void> {
    const file: File | undefined = event?.target?.files?.[0];
    if (!file) return;

    this.cameraError = '';
    this.lookupError = '';

    try {
      if (this.cameraScanning) {
        await this.stopCamera();
      }

      this.cameraScanning = true;
      this.cdr.detectChanges();
      await new Promise(resolve => setTimeout(resolve, 50));

      const qrScanner = this.ensureQrReaderInstance();
      const decodedText = await qrScanner.scanFile(file, true);

      this.cameraScanning = false;
      this.scannedCode = this.extractPassCodeFromScan(decodedText);
      this.lookupQRCode();
      this.cdr.detectChanges();
    } catch (err: any) {
      console.error('QR image scan failed:', err);
      this.cameraScanning = false;
      this.cameraError =
        'Could not read a QR code from that image. Try another image or enter the Pass Code manually.';
      this.cdr.detectChanges();
    } finally {
      if (event?.target) {
        event.target.value = '';
      }
    }
  }

  private extractItemStock(item: any): number {
    const raw =
      item?.stock ??
      item?.stock_quantity ??
      item?.stockQuantity ??
      item?.quantity ??
      item?.available_stock;
    if (raw === undefined || raw === null || raw === '') {
      return 20;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  }

  private normalizeMenuItem(item: any) {
    const key = String(item?.id ?? item?.name ?? '');
    const stock = this.extractItemStock(item);
    if (!this.stockRestockAmount[key]) {
      this.stockRestockAmount[key] = 10;
    }
    return {
      ...item,
      stock
    };
  }

  getItemStock(item: any): number {
    if (!item) return 0;
    const matched = this.menuItems.find(
      m => (item.id !== undefined && item.id !== null && m.id === item.id) ||
           String(m.name || '').toLowerCase().trim() === String(item.name || '').toLowerCase().trim()
    );
    return matched ? this.extractItemStock(matched) : this.extractItemStock(item);
  }

  isItemOutOfStock(item: any): boolean {
    return this.getItemStock(item) <= 0;
  }

  getCartQtyForItem(item: any): number {
    if (!item) return 0;
    const found = this.counterCart.find(
      c => (item.id !== undefined && item.id !== null && c.id === item.id) ||
           String(c.name || '').toLowerCase().trim() === String(item.name || '').toLowerCase().trim()
    );
    return found ? Number(found.quantity) || 0 : 0;
  }

  canAddMoreToCart(item: any): boolean {
    const available = this.getItemStock(item);
    if (available <= 0) return false;
    return this.getCartQtyForItem(item) < available;
  }

  private deductStockForItems(
    items: Array<{ id?: any; name?: string; qty?: number; quantity?: number }>,
    orderKey?: string
  ): void {
    const normalizedKey = String(orderKey || '').trim().toLowerCase();
    if (normalizedKey && this.deductedOrderCodes.has(normalizedKey)) {
      return;
    }

    let changed = false;
    for (const ordered of items || []) {
      const qtyToDeduct = Math.max(0, Number(ordered.qty ?? ordered.quantity ?? 1) || 0);
      if (qtyToDeduct <= 0) continue;

      const target = this.menuItems.find(
        m => (ordered.id !== undefined && ordered.id !== null && m.id === ordered.id) ||
             String(m.name || '').toLowerCase().trim() === String(ordered.name || '').toLowerCase().trim()
      );

      if (target) {
        const currentStock = this.extractItemStock(target);
        const nextStock = Math.max(0, currentStock - qtyToDeduct);
        target.stock = nextStock;
        this.persistStockToBackend(target, nextStock);
        changed = true;
      }
    }

    if (changed) {
      if (normalizedKey) {
        this.deductedOrderCodes.add(normalizedKey);
      }
      this.broadcastSync('STOCK_UPDATED');
    }
    this.cdr.detectChanges();
  }

  get filteredStockItems(): any[] {
    const q = this.stockSearchQuery.toLowerCase().trim();
    return this.menuItems.filter((item: any) => {
      const stock = this.getItemStock(item);
      const matchesQuery = !q ||
        String(item?.name || '').toLowerCase().includes(q) ||
        String(item?.category || '').toLowerCase().includes(q);

      if (!matchesQuery) return false;
      if (this.stockFilter === 'out') return stock <= 0;
      if (this.stockFilter === 'low') return stock > 0 && stock <= 5;
      return true;
    });
  }

  get outOfStockCount(): number {
    return this.menuItems.filter(item => this.getItemStock(item) <= 0).length;
  }

  get lowStockCount(): number {
    return this.menuItems.filter(item => {
      const s = this.getItemStock(item);
      return s > 0 && s <= 5;
    }).length;
  }

  getStockKey(item: any): string {
    return String(item?.id ?? item?.name ?? '');
  }

  private persistStockToBackend(item: any, nextStock: number): void {
    if (item?.id === undefined || item?.id === null) return;
    this.apiService.updateMenuStock(item.id, nextStock).subscribe({
      next: () => this.broadcastSync('STOCK_UPDATED'),
      error: (err: any) => console.error('Failed to sync stock to backend:', err)
    });
  }

  adjustStock(item: any, delta: number): void {
    if (!this.isAdminUser || !item) return;
    const current = this.getItemStock(item);
    const nextStock = Math.max(0, current + delta);
    item.stock = nextStock;
    this.persistStockToBackend(item, nextStock);
    this.stockStatusMessage = `Updated ${item.name} stock to ${nextStock}.`;
    this.cdr.detectChanges();
  }

  applyRestockAmount(item: any): void {
    if (!this.isAdminUser || !item) return;
    const key = this.getStockKey(item);
    const addQty = Math.max(1, Number(this.stockRestockAmount[key]) || 1);
    const nextStock = this.getItemStock(item) + addQty;
    item.stock = nextStock;
    this.persistStockToBackend(item, nextStock);
    this.stockStatusMessage = `Added +${addQty} to ${item.name} (Now: ${nextStock}).`;
    this.cdr.detectChanges();
  }

  loadInventory(): void {
    this.apiService.getMenuItems().subscribe({
      next: (data: any) => {
        const rawList = Array.isArray(data) ? data : (data?.items || data?.data || []);
        this.menuItems = rawList.map((item: any) => this.normalizeMenuItem(item));
        this.cdr.detectChanges();
      },
      error: (err: any) => console.error('Error fetching inventory:', err)
    });
  }

  get filteredKioskItems(): any[] {
    const cat = this.selectedKioskCategory.toLowerCase().trim();
    const q = this.kioskSearchQuery.toLowerCase().trim();

    return this.menuItems.filter((item: any) => {
      const itemCat = String(item?.category || '').toLowerCase().trim();
      const matchesCat = cat === 'all' || itemCat === cat;
      const matchesQuery = !q || String(item?.name || '').toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }

  addItemToCounterCart(item: any): void {
    if (!item) return;
    this.counterOrderError = '';
    this.counterOrderSuccess = '';

    const availableStock = this.getItemStock(item);
    if (availableStock <= 0) {
      this.counterOrderError = `${item.name} is currently Out of Stock.`;
      this.cdr.detectChanges();
      return;
    }

    const existing = this.counterCart.find(c => c.id === item.id);
    const currentInCart = existing ? existing.quantity : 0;

    if (currentInCart >= availableStock) {
      this.counterOrderError = `Only ${availableStock} left in stock for ${item.name}.`;
      this.cdr.detectChanges();
      return;
    }

    if (existing) {
      existing.quantity += 1;
    } else {
      this.counterCart.push({
        id: item.id,
        name: item.name,
        category: item.category,
        image_url: item.image_url,
        price: Number(item.price) || 0,
        quantity: 1
      });
    }
    this.cdr.detectChanges();
  }

  increaseCounterQty(item: CounterCartItem): void {
    this.counterOrderError = '';
    const availableStock = this.getItemStock(item);
    const currentQty = Number(item.quantity) || 0;

    if (availableStock <= 0 || currentQty >= availableStock) {
      this.counterOrderError = `Cannot add more ${item.name} — only ${availableStock} in stock.`;
      this.cdr.detectChanges();
      return;
    }

    item.quantity = currentQty + 1;
    this.cdr.detectChanges();
  }

  decreaseCounterQty(item: CounterCartItem): void {
    this.counterOrderError = '';
    const current = Number(item.quantity) || 1;
    if (current > 1) {
      item.quantity = current - 1;
    } else {
      this.removeItemFromCounterCart(item);
    }
    this.cdr.detectChanges();
  }

  removeItemFromCounterCart(item: CounterCartItem): void {
    this.counterOrderError = '';
    this.counterCart = this.counterCart.filter(c => c.id !== item.id);
    this.cdr.detectChanges();
  }

  clearCounterCart(): void {
    this.counterCart = [];
    this.counterOrderError = '';
    this.xenditCheckoutUrl = '';
    this.cdr.detectChanges();
  }

  getCounterSubtotal(): number {
    return this.counterCart.reduce(
      (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 0),
      0
    );
  }

  generateQueueNumber(): string {
    const num = String(Math.floor(1 + Math.random() * 999)).padStart(3, '0');
    return `#${num}`;
  }

  refreshCounterQueueNumber(): void {
    this.counterQueueNumber = this.generateQueueNumber();
    this.cdr.detectChanges();
  }

  isCounterOnlinePayment(): boolean {
    return (
      this.counterPaymentOption === 'gcash' ||
      this.counterPaymentOption === 'maya' ||
      this.counterPaymentOption === 'card'
    );
  }

  placeCounterOrder(autoPrint: boolean = false): void {
    if (this.submittingCounterOrder) return;
    this.counterOrderError = '';
    this.counterOrderSuccess = '';
    this.xenditCheckoutUrl = '';

    if (this.counterCart.length === 0) {
      this.counterOrderError = 'Add at least one menu item to the counter order.';
      this.cdr.detectChanges();
      return;
    }

    for (const line of this.counterCart) {
      const available = this.getItemStock(line);
      if (available <= 0) {
        this.counterOrderError = `${line.name} is Out of Stock. Remove it before placing the order.`;
        this.cdr.detectChanges();
        return;
      }
      if (line.quantity > available) {
        this.counterOrderError = `Only ${available} of ${line.name} available in stock.`;
        this.cdr.detectChanges();
        return;
      }
    }

    const queueNumber = (this.counterQueueNumber || this.generateQueueNumber()).trim();
    const formattedQueue = queueNumber.startsWith('#') ? queueNumber : `#${queueNumber}`;
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const rand = String(Math.floor(1000 + Math.random() * 9000));
    const counterCode = `CNT-${yyyy}${mm}${dd}-${rand}`;

    const itemsSnapshot = this.counterCart.map(it => ({
      id: it.id,
      name: it.name,
      category: it.category,
      price: Number(it.price) || 0,
      quantity: Number(it.quantity) || 1,
      subtotal: (Number(it.price) || 0) * (Number(it.quantity) || 1)
    }));

    const subtotal = this.getCounterSubtotal();
    const isOnline = this.isCounterOnlinePayment();
    const paymentStatus: 'PAID' | 'UNPAID' = 'UNPAID';
    const orderStatus = isOnline
      ? `Awaiting Xendit (${this.counterPaymentOption.toUpperCase()})`
      : 'Awaiting Counter Payment';
    const customerName = String(this.counterCustomerName || 'Walk-In Customer').trim() || 'Walk-In Customer';
    const createdAtIso = now.toISOString();

    const orderPayload = {
      passCode: counterCode,
      queueNumber: formattedQueue,
      orderSource: 'COUNTER_KIOSK',
      customerName,
      customerId: null,
      customerEmail: null,
      createdAt: createdAtIso,
      diningOption: this.counterDiningOption,
      items: itemsSnapshot,
      subtotal,
      discountAmount: 0,
      loyaltyRewardApplied: null,
      total: subtotal,
      paymentMethod: this.counterPaymentOption,
      paymentStatus,
      orderStatus,
      estimatedPickupMinutes: 12
    };

    const normalizedCreated = this.normalizeOrderRow({
      ...orderPayload,
      items: itemsSnapshot.map(i => ({
        id: i.id,
        name: i.name,
        quantity: i.quantity,
        price: i.price
      }))
    });

    const finalizeOrderState = (checkoutUrl: string = '') => {
      this.deductStockForItems(normalizedCreated.items, counterCode);
      this.orders = [normalizedCreated, ...this.orders.filter(o => o.passCode !== counterCode)];
      this.receiptOrder = normalizedCreated;
      this.currentOrder = normalizedCreated;
      this.xenditCheckoutUrl = checkoutUrl;
      this.counterCart = [];
      this.counterCustomerName = 'Walk-In Customer';
      this.counterQueueNumber = this.generateQueueNumber();
      this.submittingCounterOrder = false;
      this.broadcastSync('ORDERS_UPDATED');

      if (isOnline && checkoutUrl) {
        this.counterOrderSuccess = `Redirecting to Xendit checkout for ${formattedQueue}...`;
        this.cdr.detectChanges();
        window.location.assign(checkoutUrl);
        return;
      } else if (isOnline) {
        this.counterOrderSuccess = `Counter order ${formattedQueue} created for ${this.counterPaymentOption.toUpperCase()} via Xendit.`;
      } else {
        this.counterOrderSuccess = `Counter order ${formattedQueue} created (${this.counterDiningOption === 'dine-in' ? 'Dine-In' : 'Take-Out'} • CASH).`;
      }
      this.cdr.detectChanges();

      if (autoPrint) {
        setTimeout(() => this.printReceipt(normalizedCreated), 80);
      }
    };

    this.submittingCounterOrder = true;

    const saveOrderThenXendit = () => {
      if (!isOnline) {
        finalizeOrderState('');
        return;
      }

      this.apiService
        .createXenditPayment({
          externalId: counterCode,
          passCode: counterCode,
          amount: subtotal,
          customerName,
          paymentMethod: this.counterPaymentOption,
          description: `Mr. Hungry Counter ${formattedQueue} (${customerName})`,
          returnPath: '/kiosk'
        })
        .subscribe({
          next: (res: any) => {
            const invoiceId = res?.invoiceId || res?.invoice_id || res?.id || '';
            if (invoiceId) {
              this.savePendingXendit(String(invoiceId), counterCode);
            }
            finalizeOrderState(res?.invoice_url || res?.invoiceUrl || res?.checkout_url || '');
          },
          error: (err: any) => {
            console.error('Xendit checkout creation failed:', err);
            this.counterOrderError =
              err?.error?.error || err?.error?.message || 'Could not reach Xendit endpoint. Order created as awaiting payment.';
            finalizeOrderState('');
          }
        });
    };

    this.apiService.createOrder(orderPayload).subscribe({
      next: () => saveOrderThenXendit(),
      error: (err: any) => {
        console.error('Failed to save counter order to backend, keeping in terminal session:', err);
        saveOrderThenXendit();
      }
    });
  }

  private parseOrderTimestamp(ord: any): Date {
    const rawDate = ord?.updated_at || ord?.updatedAt || ord?.created_at || ord?.createdAt;
    if (rawDate) {
      const parsed = new Date(rawDate);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }

    const codeStr = String(ord?.pass_code || ord?.passCode || ord?.id || '');
    const match = codeStr.match(/(20\d{2})(\d{2})(\d{2})/);
    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]) - 1;
      const day = Number(match[3]);
      let hours = 0;
      let minutes = 0;

      const timeStr = String(ord?.time || '');
      const hhmmMatch = timeStr.match(/(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
      if (hhmmMatch) {
        hours = Number(hhmmMatch[1]);
        minutes = Number(hhmmMatch[2]);
        const meridiem = (hhmmMatch[3] || '').toUpperCase();
        if (meridiem === 'PM' && hours < 12) hours += 12;
        if (meridiem === 'AM' && hours === 12) hours = 0;
      }

      const fallbackDate = new Date(year, month, day, hours, minutes, 0);
      if (!Number.isNaN(fallbackDate.getTime())) {
        return fallbackDate;
      }
    }

    return new Date();
  }

  private formatDateKey(date: Date): string {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  private formatMonthKey(date: Date): string {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    return `${yyyy}-${mm}`;
  }

  private formatDateLabel(date: Date): string {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  private formatMonthLabel(date: Date): string {
    return date.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric'
    });
  }

  private formatTimeLabel(date: Date, rawTimeFallback?: string): string {
    if (date && !Number.isNaN(date.getTime())) {
      const hasExplicitTime =
        date.getHours() !== 0 ||
        date.getMinutes() !== 0 ||
        date.getSeconds() !== 0 ||
        /\d{1,2}:\d{2}/.test(String(rawTimeFallback || ''));
      if (hasExplicitTime) {
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
    }
    return rawTimeFallback || 'Just now';
  }

  private isCompletedOrder(ord: any): boolean {
    const status = String(ord?.orderStatus || ord?.order_status || '').toLowerCase().trim();
    return status.includes('completed') || status.includes('claimed') || status.includes('done');
  }

  private isPaidOrder(ord: any): boolean {
    const payStatus = String(ord?.paymentStatus || ord?.payment_status || '').toUpperCase().trim();
    const orderStatus = String(ord?.orderStatus || ord?.order_status || '').toLowerCase().trim();
    return (
      payStatus === 'PAID' ||
      payStatus === 'SETTLED' ||
      orderStatus.startsWith('paid') ||
      orderStatus.includes('cooking') ||
      orderStatus.includes('ready')
    );
  }

  get upcomingOrders(): any[] {
    return this.orders
      .filter(ord => !this.isCompletedOrder(ord) && !this.isPaidOrder(ord))
      .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  }

  get pendingOrders(): any[] {
    return this.orders
      .filter(ord => !this.isCompletedOrder(ord) && this.isPaidOrder(ord))
      .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  }

  get completedOrders(): any[] {
    return this.orders
      .filter(ord => this.isCompletedOrder(ord))
      .sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));
  }

  get completedMonthOptions(): Array<{ key: string; label: string; count: number }> {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const ord of this.completedOrders) {
      const mKey = ord.monthKey || 'unknown';
      const existing = map.get(mKey);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(mKey, {
          key: mKey,
          label: ord.monthLabel || mKey,
          count: 1
        });
      }
    }
    return Array.from(map.values());
  }

  get completedGroupedByMonthAndDate(): CompletedMonthGroup[] {
    const filtered =
      this.selectedCompletedMonth === 'all'
        ? this.completedOrders
        : this.completedOrders.filter(o => o.monthKey === this.selectedCompletedMonth);

    const monthMap = new Map<string, CompletedMonthGroup>();

    for (const ord of filtered) {
      const mKey = ord.monthKey || 'unknown';
      const mLabel = ord.monthLabel || 'Other';
      const dKey = ord.dateKey || 'unknown-date';
      const dLabel = ord.dateLabel || 'Unknown Date';
      const orderTotal = Number(ord.total) || 0;

      if (!monthMap.has(mKey)) {
        monthMap.set(mKey, {
          monthKey: mKey,
          monthLabel: mLabel,
          count: 0,
          totalAmount: 0,
          dateGroups: []
        });
      }

      const monthGroup = monthMap.get(mKey)!;
      monthGroup.count += 1;
      monthGroup.totalAmount += orderTotal;

      let dateGroup = monthGroup.dateGroups.find(dg => dg.dateKey === dKey);
      if (!dateGroup) {
        dateGroup = {
          dateKey: dKey,
          dateLabel: dLabel,
          count: 0,
          totalAmount: 0,
          orders: []
        };
        monthGroup.dateGroups.push(dateGroup);
      }

      dateGroup.count += 1;
      dateGroup.totalAmount += orderTotal;
      dateGroup.orders.push(ord);
    }

    return Array.from(monthMap.values());
  }

  private normalizeOrderRow(ord: any) {
    const rawDining = String(ord.dining_option || ord.diningOption || 'dine-in').toLowerCase().trim();
    const diningOption: StaffDiningOption = rawDining === 'take-out' ? 'take-out' : 'dine-in';

    const parsedDate = this.parseOrderTimestamp(ord);
    const rawTimeStr = typeof ord.time === 'string' && ord.time.trim() ? ord.time.trim() : '';
    const rawPayStatus = String(ord.payment_status || ord.paymentStatus || 'UNPAID').toUpperCase().trim() || 'UNPAID';
    const rawOrderStatus = String(ord.order_status || ord.orderStatus || '').trim();
    const fallbackStatus = rawPayStatus === 'PAID' ? 'Paid • Cooking Now' : 'Awaiting Counter Payment';

    let parsedItems = ord.items;
    if (typeof parsedItems === 'string') {
      try {
        parsedItems = JSON.parse(parsedItems);
      } catch {
        parsedItems = [];
      }
    }

    return {
      id: ord.pass_code || ord.passCode || ord.id,
      passCode: ord.pass_code || ord.passCode || String(ord.id || ''),
      queueNumber: ord.queue_number || ord.queueNumber || '#000',
      diningOption,
      diningLabel: diningOption === 'take-out' ? 'Take-Out' : 'Dine-In',
      customer: ord.customer_name || ord.customerName || ord.customer || 'Guest Customer',
      items: (Array.isArray(parsedItems) ? parsedItems : []).map((it: any) => ({
        id: it.id ?? it.menu_item_id ?? it.menuItemId,
        name: it.name,
        qty: it.quantity ?? it.qty ?? 1,
        price: Number(it.price) || 0
      })),
      total: Number(ord.total) || 0,
      paymentMethod: ord.payment_method || ord.paymentMethod || 'cash',
      paymentStatus: rawPayStatus,
      orderStatus: rawOrderStatus || fallbackStatus,
      estimatedPickupMinutes: Number(ord.estimated_pickup_minutes ?? ord.estimatedPickupMinutes) || 0,
      timestampMs: parsedDate.getTime(),
      dateKey: this.formatDateKey(parsedDate),
      monthKey: this.formatMonthKey(parsedDate),
      dateLabel: this.formatDateLabel(parsedDate),
      monthLabel: this.formatMonthLabel(parsedDate),
      time: this.formatTimeLabel(parsedDate, rawTimeStr)
    };
  }

  loadOrders(): void {
    const terminalRole = this.isAdminUser ? 'admin' : 'staff';
    this.apiService.getOrders({ role: terminalRole }).subscribe({
      next: (data: any) => {
        const list = Array.isArray(data) ? data : (data?.orders || data?.data || []);
        this.orders = list.map((ord: any) => this.normalizeOrderRow(ord));
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Error fetching orders from backend, falling back to local storage:', err);
        const localPasses = JSON.parse(localStorage.getItem('mrHungryQrPasses') || '[]');
        this.orders = localPasses.map((p: any) => this.normalizeOrderRow(p));
        this.cdr.detectChanges();
      }
    });
  }

  private extractPassCodeFromScan(rawInput: string): string {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return '';

    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed?.passCode) return String(parsed.passCode).trim();
        if (parsed?.queueNumber) return String(parsed.queueNumber).trim();
      } catch {
        // Not valid JSON, treat as plain text
      }
    }
    return trimmed;
  }

  lookupQRCode(): void {
    this.lookupError = '';
    const rawCode = this.extractPassCodeFromScan(this.scannedCode);
    if (!rawCode) {
      this.lookupError = 'Please scan or enter a QR Pass Code or Queue # first.';
      this.cdr.detectChanges();
      return;
    }

    const normalizedCode = rawCode.toLowerCase();
    const queueWithoutHash = rawCode.replace(/^#/, '').toLowerCase();

    const matchedLocal = this.orders.find((o: any) => {
      const passMatch = String(o.passCode || '').trim().toLowerCase() === normalizedCode;
      const queueRaw = String(o.queueNumber || '').trim().toLowerCase();
      const queueClean = queueRaw.replace(/^#/, '');
      return passMatch || queueRaw === normalizedCode || queueClean === queueWithoutHash;
    });

    if (matchedLocal) {
      this.currentOrder = { ...matchedLocal };
      this.receiptOrder = { ...matchedLocal };
      this.cdr.detectChanges();
      return;
    }

    this.apiService.getOrders({ passCode: rawCode }).subscribe({
      next: (rows: any) => {
        const list = Array.isArray(rows) ? rows : (rows?.orders || rows?.data || []);
        const found =
          list.find((ord: any) => {
            const p = String(ord.pass_code || ord.passCode || '').trim().toLowerCase();
            const q = String(ord.queue_number || ord.queueNumber || '').trim().toLowerCase();
            return p === normalizedCode || q === normalizedCode || q.replace(/^#/, '') === queueWithoutHash;
          }) || list[0];

        if (found) {
          const norm = this.normalizeOrderRow(found);
          this.currentOrder = norm;
          this.receiptOrder = norm;
        } else {
          this.currentOrder = null;
          this.lookupError = `No order found for "${rawCode}".`;
        }
        this.cdr.detectChanges();
      },
      error: () => {
        this.currentOrder = null;
        this.lookupError = `Could not look up "${rawCode}". Check backend connection.`;
        this.cdr.detectChanges();
      }
    });
  }

  private applyOrderPatchLocal(
    order: any,
    patch: {
      paymentStatus?: string;
      orderStatus?: string;
      estimatedPickupMinutes?: number;
      completedNow?: boolean;
    }
  ): void {
    const now = new Date();
    const applyFields = (obj: any) => {
      if (patch.paymentStatus !== undefined) obj.paymentStatus = patch.paymentStatus;
      if (patch.orderStatus !== undefined) obj.orderStatus = patch.orderStatus;
      if (patch.estimatedPickupMinutes !== undefined) obj.estimatedPickupMinutes = patch.estimatedPickupMinutes;
      if (patch.completedNow) {
        obj.timestampMs = now.getTime();
        obj.dateKey = this.formatDateKey(now);
        obj.monthKey = this.formatMonthKey(now);
        obj.dateLabel = this.formatDateLabel(now);
        obj.monthLabel = this.formatMonthLabel(now);
        obj.time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
    };

    applyFields(order);

    const target = this.orders.find(o => o.passCode === order.passCode);
    if (target && target !== order) {
      applyFields(target);
    }
    if (this.currentOrder?.passCode === order.passCode) {
      this.currentOrder = { ...order };
    }
    if (this.receiptOrder?.passCode === order.passCode) {
      this.receiptOrder = { ...order };
    }
  }

  processPayment(order: any): void {
    if (!order?.passCode) return;

    const updatedStatus = 'Paid • Cooking Now';
    this.deductStockForItems(order.items, order.passCode);

    this.apiService
      .updateOrderStatus(order.passCode, {
        payment_status: 'PAID',
        order_status: updatedStatus,
        estimated_pickup_minutes: 12
      })
      .subscribe({
        next: () => {
          this.applyOrderPatchLocal(order, {
            paymentStatus: 'PAID',
            orderStatus: updatedStatus,
            estimatedPickupMinutes: 12
          });
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          console.error('Failed to update payment status:', err);
          this.applyOrderPatchLocal(order, {
            paymentStatus: 'PAID',
            orderStatus: updatedStatus,
            estimatedPickupMinutes: 12
          });
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.detectChanges();
        }
      });
  }

  markReadyForPickup(order: any): void {
    if (!order?.passCode) return;
    const updatedStatus = 'Ready for Pickup';

    this.apiService
      .updateOrderStatus(order.passCode, {
        payment_status: 'PAID',
        order_status: updatedStatus
      })
      .subscribe({
        next: () => {
          this.applyOrderPatchLocal(order, {
            paymentStatus: 'PAID',
            orderStatus: updatedStatus
          });
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          console.error('Failed to update order status:', err);
          this.applyOrderPatchLocal(order, {
            paymentStatus: 'PAID',
            orderStatus: updatedStatus
          });
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.detectChanges();
        }
      });
  }

  markCompleted(order: any): void {
    if (!order?.passCode) return;
    const updatedStatus = 'Completed / Claimed';

    this.apiService
      .updateOrderStatus(order.passCode, {
        payment_status: 'PAID',
        order_status: updatedStatus
      })
      .subscribe({
        next: () => {
          this.applyOrderPatchLocal(order, {
            paymentStatus: 'PAID',
            orderStatus: updatedStatus,
            completedNow: true
          });
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          console.error('Failed to complete order:', err);
          this.applyOrderPatchLocal(order, {
            paymentStatus: 'PAID',
            orderStatus: updatedStatus,
            completedNow: true
          });
          this.broadcastSync('ORDERS_UPDATED');
          this.cdr.detectChanges();
        }
      });
  }

  printReceipt(order: any): void {
    if (order) {
      this.receiptOrder = order;
      this.cdr.detectChanges();
      setTimeout(() => window.print(), 50);
    } else {
      window.print();
    }
  }
}