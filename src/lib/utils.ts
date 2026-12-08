import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatarUsd(valor: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(valor);
}

/** Valor unitário em USD com centavos (ex.: custo por m³). */
export function formatarUsdUnitario(valor: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(valor);
}

export function formatarBrl(valor: number): string {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(valor);
}

export function formatarCbm(valor: number): string {
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(valor) + ' CBM';
}

export function formatarPct(valor: number, decimais = 1): string {
  return valor.toFixed(decimais) + '%';
}

export function formatarNm(valor: number): string {
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(valor) + ' NM';
}

export function formatarData(dateStr: string): string {
  if (!dateStr) return '-';
  // Aceita AAAA-MM-DD e AAAA-MM-DDTHH:mm
  const [data, hora] = dateStr.split('T');
  const [year, month, day] = data.split('-');
  return hora ? `${day}/${month}/${year} ${hora.slice(0, 5)}` : `${day}/${month}/${year}`;
}
