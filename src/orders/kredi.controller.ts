import { Controller, Post, Req, Res, Headers, HttpCode, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import type { Response } from 'express';
import { OrdersService } from './orders.service';

@Controller('webhook/kredi')
export class KrediController {
  private readonly logger = new Logger(KrediController.name);

  constructor(
    private configService: ConfigService,
    private ordersService: OrdersService,
  ) {}

  @Post()
  @HttpCode(200)
  async handleWebhook(
    @Req() req: any,
    @Res() res: Response,
    @Headers('signature-key') signatureKey: string,
    @Headers('signature') signature: string,
  ) {
    const body = req.body || {};
    const secret = (
      process.env.KREDI_SECRET_KEY ||
      this.configService.get<string>('KREDI_SECRET_KEY') ||
      ''
    )
      .replace(/^["']|["']$/g, '')
      .trim();

    if (!secret) {
      this.logger.error('Kredi webhook rejected: KREDI_SECRET_KEY is not configured');
      return res.status(503).send('Payment provider not configured');
    }

    const data = body.data || body.transaction || body;
    const reference =
      body.merchantRef ||
      body.transaction_ref ||
      body.transactionRef ||
      body.reference ||
      data.merchantRef ||
      data.transaction_ref ||
      data.transactionRef ||
      data.reference ||
      data.sessionRef ||
      body.remitReference ||
      data.remitReference;
    const remitReference =
      body.remitReference ||
      data.remitReference ||
      body.sessionId ||
      data.sessionId ||
      reference;
    const amount =
      body.amount ??
      body.amountReceived ??
      data.amount ??
      data.amountReceived;
    const amountReceived =
      body.amountReceived ??
      data.amountReceived ??
      amount;
    const status = String(
      body.status ||
      body.transaction_status ||
      body.transactionStatus ||
      body.paymentStatus ||
      body.event ||
      data.status ||
      data.transaction_status ||
      data.transactionStatus ||
      data.payment_status ||
      data.paymentStatus ||
      '',
    ).toLowerCase();

    const receivedSignature = String(signatureKey || signature || '').trim();
    const valid =
      this.isValidSignature(receivedSignature, amountReceived, remitReference, secret) ||
      this.isValidSignature(receivedSignature, amount, remitReference, secret) ||
      this.isValidSignature(receivedSignature, amountReceived, reference, secret) ||
      this.isValidSignature(receivedSignature, amount, reference, secret);
    if (!valid) {
      this.logger.warn(`Rejected Kredi webhook with invalid signature for ${reference || 'unknown reference'}`);
      return res.status(400).send('Invalid signature');
    }

    if (!reference) {
      this.logger.warn('Kredi webhook received without a transaction reference');
      return res.status(200).send('Ignored');
    }

    if (status && !/success|successful|paid|completed|approved|confirmed/.test(status)) {
      this.logger.log(`Kredi webhook status ${status} for ${reference}; order not marked paid`);
      return res.status(200).send('Webhook processed');
    }

    try {
      const order = await this.ordersService.markKrediPaid(
        String(reference),
        Number(amountReceived ?? amount),
        String(remitReference || reference),
      );
      if (!order) {
        this.logger.warn(`Kredi webhook: no order found for ${reference}`);
      }
    } catch (err) {
      this.logger.error(`Failed to process Kredi webhook: ${(err as Error).message}`);
      return res.status(500).send('Webhook processing failed');
    }

    return res.status(200).send('Webhook processed');
  }

  private isValidSignature(signature: string, amount: any, reference: any, secret: string): boolean {
    if (!signature) return false;
    const amountVariants = new Set<string>([
      String(amount ?? ''),
      Number(amount || 0).toFixed(2),
      String(Number(amount || 0)),
    ]);
    const ref = String(reference ?? '');
    for (const amountValue of amountVariants) {
      const expected = crypto
        .createHash('sha512')
        .update(`${amountValue}-${secret}-${ref}`)
        .digest('hex');
      if (
        expected.length === signature.length &&
        crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
      ) {
        return true;
      }
    }
    return false;
  }
}
