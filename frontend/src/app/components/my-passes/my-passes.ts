import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { generateRealQrDataUrl } from '../../utils/qr-code.util';

export interface CustomerPassItem {
  id?: any;
  name: string;
  price?: number;
  quantity: number;
  subtotal: number;
}

export interface CustomerPassRecord {
  passCode: string;
  queueNumber: string;
  customerName: string;
  customerId: string | number | null;
  customerEmail: string | null;
  createdAt: string;
  items: CustomerPassItem[];
  subtotal: number;
  discountAmount: number;
  total: number;
  paymentMethod: string;
  paymentStatus: string;
  orderStatus: string;
  estimatedPickupMinutes: number;
  qrDataUrl: string;
}

@Component({
  selector: 'app-my-passes',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './my-passes.html',
  styleUrl: './my-passes.css'
})
export class MyPasses implements OnInit, OnDestroy {
  passes: CustomerPassRecord[] = [];
  selectedPass: CustomerPassRecord | null = null;
  currentUser: any = null;
  isLoggedIn: boolean = false;
  loading: boolean = true;
  copiedPassCode: boolean = false;

  loadingMessages: string[] = [
    'Connecting to MySQL database...',
    'Fetching your QR passes...',
    'Checking payment & queue statuses...',
    'Almost ready to display your passes...'
  ];
  currentLoadingMessage: string = this.loadingMessages[0];
  private messageInterval: any;

  constructor(
    private apiService: ApiService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    const sessionData = localStorage.getItem('currentUser');
    if (sessionData) {
      try {
        this.currentUser = JSON.parse(sessionData);
        this.isLoggedIn = Boolean(this.currentUser);
      } catch {
        this.currentUser = null;
        this.isLoggedIn = false;
      }
    }
    this.loadPasses();
  }

  ngOnDestroy(): void {
    this.stopLoadingMessages();
  }

  startLoadingMessages(): void {
    let index = 0;
    this.currentLoadingMessage = this.loadingMessages[0];
    this.stopLoadingMessages();

    this.messageInterval = setInterval(() => {
      index = (index + 1) % this.loadingMessages.length;
      this.currentLoadingMessage = this.loadingMessages[index];
      this.cdr.detectChanges();
    }, 1200);
  }

  stopLoadingMessages(): void {
    if (this.messageInterval) {
      clearInterval(this.messageInterval);
      this.messageInterval = null;
    }
  }

  private parseItems(rawItems: any): CustomerPassItem[] {
    let parsed = rawItems;
    if (typeof rawItems === 'string') {
      try {
        parsed = JSON.parse(rawItems);
      } catch {
        parsed = [];
      }
    }
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item: any) => {
      const price = Number(item.price) || 0;
      const quantity = Number(item.quantity) || 1;
      const subtotal = item.subtotal !== undefined ? Number(item.subtotal) : price * quantity;
      return {
        id: item.id,
        name: item.name || 'Menu Item',
        price,
        quantity,
        subtotal
      };
    });
  }

  private normalizePass(raw: any): CustomerPassRecord {
    const passCode = raw.passCode || raw.pass_code || String(raw.id || 'MHK-PASS');
    const queueNumber = raw.queueNumber || raw.queue_number || '#000';
    const items = this.parseItems(raw.items);
    const computedSubtotal = items.reduce((sum, line) => sum + line.subtotal, 0);
    const total = Number(raw.total) || computedSubtotal;
    const discountAmount = Number(raw.discountAmount ?? raw.discount_amount) || 0;
    const subtotal = Number(raw.subtotal) || total + discountAmount;

    const rawId =
      raw.customerId ??
      raw.customer_id ??
      raw.userId ??
      raw.user_id ??
      null;
    const rawEmail =
      raw.customerEmail ??
      raw.customer_email ??
      raw.email ??
      raw.userEmail ??
      null;

    return {
      passCode,
      queueNumber,
      customerName:
        raw.customerName ||
        raw.customer_name ||
        raw.customer ||
        raw.username ||
        'Guest',
      customerId: rawId !== null && rawId !== undefined && rawId !== '' ? String(rawId) : null,
      customerEmail: rawEmail ? String(rawEmail).toLowerCase().trim() : null,
      createdAt: raw.created_at
        ? new Date(raw.created_at).toLocaleString()
        : (raw.createdAt || 'Recent'),
      items,
      subtotal,
      discountAmount,
      total,
      paymentMethod: String(raw.paymentMethod || raw.payment_method || 'cash').toLowerCase(),
      paymentStatus: String(raw.paymentStatus || raw.payment_status || 'UNPAID').toUpperCase(),
      orderStatus: raw.orderStatus || raw.order_status || raw.fulfillment || 'Awaiting Counter Payment',
      estimatedPickupMinutes: Number(raw.estimatedPickupMinutes ?? raw.estimated_pickup_minutes) || 12,
      qrDataUrl:
        raw.qrDataUrl ||
        generateRealQrDataUrl(JSON.stringify({ passCode, queueNumber }), 240)
    };
  }

  private belongsToCurrentUser(pass: CustomerPassRecord): boolean {
    if (!this.isLoggedIn || !this.currentUser) {
      return false;
    }

    const role = String(this.currentUser.role || '').toLowerCase();
    if (role === 'admin') {
      return true;
    }

    const userId =
      this.currentUser.id !== null && this.currentUser.id !== undefined && this.currentUser.id !== ''
        ? String(this.currentUser.id)
        : null;
    const userEmail = this.currentUser.email
      ? String(this.currentUser.email).toLowerCase().trim()
      : null;

    if (userId && pass.customerId && pass.customerId === userId) {
      return true;
    }
    if (userEmail && pass.customerEmail && pass.customerEmail === userEmail) {
      return true;
    }

    const possibleUserNames = [
      this.currentUser.username,
      this.currentUser.name,
      this.currentUser.fullName
    ]
      .filter(Boolean)
      .map((v: string) => String(v).toLowerCase().trim());

    const passCustomer = String(pass.customerName || '').toLowerCase().trim();
    if (passCustomer && possibleUserNames.includes(passCustomer)) {
      return true;
    }

    return false;
  }

  loadPasses(): void {
    this.loading = true;
    this.startLoadingMessages();

    if (!this.isLoggedIn || !this.currentUser) {
      this.passes = [];
      setTimeout(() => {
        this.loading = false;
        this.stopLoadingMessages();
        this.cdr.detectChanges();
      }, 1500);
      return;
    }

    this.apiService.getOrders().subscribe({
      next: (data: any) => {
        console.log('currentUser:', this.currentUser);
        console.log('getOrders response:', data);
        const list = Array.isArray(data) ? data : (data?.orders || data?.data || []);
        this.passes = list
          .map((ord: any) => this.normalizePass(ord))
          .filter((pass: CustomerPassRecord) => this.belongsToCurrentUser(pass));
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('getOrders error:', err);
        this.passes = [];
        this.cdr.detectChanges();
      }
    });

    setTimeout(() => {
      this.loading = false;
      this.stopLoadingMessages();
      this.cdr.detectChanges();
    }, 1500);
  }

  openPassModal(pass: CustomerPassRecord): void {
    this.selectedPass = pass;
    this.copiedPassCode = false;
  }

  closePassModal(): void {
    this.selectedPass = null;
    this.copiedPassCode = false;
  }

  copyPassNumber(pass: CustomerPassRecord): void {
    if (!pass) return;
    const textToCopy = `${pass.passCode} (Queue ${pass.queueNumber})`;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textToCopy).then(() => {
        this.copiedPassCode = true;
        this.cdr.detectChanges();
        setTimeout(() => {
          this.copiedPassCode = false;
          this.cdr.detectChanges();
        }, 2000);
      });
    }
  }

  saveQrPassToDevice(pass: CustomerPassRecord): void {
    if (!pass) return;

    const cardCanvas = document.createElement('canvas');
    cardCanvas.width = 560;
    cardCanvas.height = 760;
    const ctx = cardCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cardCanvas.width, cardCanvas.height);

    ctx.fillStyle = '#f97316';
    ctx.fillRect(0, 0, cardCanvas.width, 14);

    ctx.fillStyle = '#18181b';
    ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MR HUNGRY KITCHEN', 280, 62);

    ctx.fillStyle = '#71717a';
    ctx.font = '600 15px system-ui, -apple-system, sans-serif';
    ctx.fillText('ORDER QR PASS & QUEUE NUMBER', 280, 90);

    ctx.fillStyle = '#fff7ed';
    ctx.fillRect(40, 114, 480, 112);
    ctx.strokeStyle = '#fed7aa';
    ctx.lineWidth = 2;
    ctx.strokeRect(40, 114, 480, 112);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#9a3412';
    ctx.font = 'bold 12px system-ui, -apple-system, sans-serif';
    ctx.fillText('ORDER PASS NUMBER', 62, 142);

    ctx.fillStyle = '#18181b';
    ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(pass.passCode, 62, 174);

    ctx.fillStyle = '#52525b';
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Status: ${pass.orderStatus}`, 62, 204);

    ctx.fillStyle = '#18181b';
    ctx.fillRect(396, 130, 106, 78);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fdba74';
    ctx.font = 'bold 11px system-ui, -apple-system, sans-serif';
    ctx.fillText('QUEUE #', 449, 154);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(pass.queueNumber, 449, 188);

    const qrImg = new Image();
    qrImg.onload = () => {
      ctx.drawImage(qrImg, 165, 250, 230, 230);

      ctx.textAlign = 'center';
      ctx.fillStyle = '#18181b';
      ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
      ctx.fillText(`Total: ₱${pass.total} (${pass.paymentMethod.toUpperCase()})`, 280, 518);

      ctx.fillStyle = '#52525b';
      ctx.font = '600 14px system-ui, -apple-system, sans-serif';
      ctx.fillText(`Customer: ${pass.customerName}`, 280, 548);

      if (pass.paymentStatus === 'PAID') {
        ctx.fillStyle = '#15803d';
        ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
        ctx.fillText(`Cooking now • Est. pickup in ~${pass.estimatedPickupMinutes} mins`, 280, 578);
      } else {
        ctx.fillStyle = '#b45309';
        ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
        ctx.fillText('Present at counter to pay & start order', 280, 578);
      }

      ctx.fillStyle = '#71717a';
      ctx.font = '13px system-ui, -apple-system, sans-serif';
      ctx.fillText(pass.createdAt, 280, 610);

      const link = document.createElement('a');
      link.download = `${pass.passCode}.png`;
      link.href = cardCanvas.toDataURL('image/png');
      link.click();
    };
    qrImg.src = pass.qrDataUrl;
  }
}