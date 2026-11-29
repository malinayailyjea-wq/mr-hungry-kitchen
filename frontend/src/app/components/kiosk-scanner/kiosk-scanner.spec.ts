import { ComponentFixture, TestBed } from '@angular/core/testing';

import { KioskScanner } from './kiosk-scanner';

describe('KioskScanner', () => {
  let component: KioskScanner;
  let fixture: ComponentFixture<KioskScanner>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [KioskScanner],
    }).compileComponents();

    fixture = TestBed.createComponent(KioskScanner);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
