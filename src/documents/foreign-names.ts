// Complete labels of invoices in other languages of Europe. They count only as a whole, also beside an English label: "Purchase order / Bestell-Nr.".
import type { Kind } from './labels.js';

export const FOREIGN_NAMES: Partial<Record<Kind, Record<string, string>>> = {
  date: {
    due: `fällig am|fällig|fälligkeit|fälligkeitsdatum|zahlbar bis|zu zahlen bis|termin płatności|data płatności|scadenza|data scadenza|data di scadenza|vade|vade tarihi|son ödeme tarihi|échéance|date échéance|date déchéance|à payer avant le|vencimiento|fecha de vencimiento|fecha vencimiento
      vencimento|data de vencimento|vervaldatum|vervaldag|uiterste betaaldatum|te betalen voor|förfallodatum|förfallodag|forfaldsdato|forfallsdato|eräpäivä|splatnost|datum splatnosti|fizetési határidő`,
    issue: `rechnungsdatum|ausstellungsdatum|belegdatum|data wystawienia|data faktury|data fattura|data emissione|data documento|fatura tarihi|düzenleme tarihi|date de facture|émise le|émis le|facture du|facturée le|date d'émission de la facture|emitida el|emitido el|fecha de expedición|expedida el|emessa il|ausgestellt am|date facture|date de la facture|date démission|fecha de factura|fecha factura|fecha de emisión
      data de emissão|data da fatura|factuurdatum|fakturadatum|fakturadato|laskun päivämäärä|laskun pvm|datum vystavení|számla kelte|kiállítás dátuma`,
    ship: `lieferdatum|leistungsdatum|versanddatum|data sprzedaży|data dostawy|data wykonania usługi|data di consegna|data consegna|sevk tarihi|teslim tarihi|date de livraison|fecha de entrega|data de entrega|leverdatum|leveransdatum|leveringsdato|toimituspäivä`,
    order: `bestelldatum|auftragsdatum|data zamówienia|data ordine|sipariş tarihi|date de commande|fecha de pedido|fecha pedido|data do pedido|besteldatum|orderdatum|ordredato|tilauspäivä`
  },
  code: {
    invoice: `rechnung nr|rechnungs nr|rechnungsnr|rechnungsnummer|re nr|faktura nr|nr faktury|numer faktury|n fattura|nr fattura|fattura n|fattura nr|fattura no|numero fattura|numero documento|fatura no|fatura nr|fatura numarası|facture n|facture no|facture nr|n facture|no facture|n de facture|no de facture|numéro de facture
      factura no|factura nr|factura nº|factura n|n factura|nº factura|n de factura|nº de factura|no de factura|número de factura|número factura|fatura nº|nº fatura|nº da fatura|número da fatura|factuur nr|factuurnr|factuurnummer|fakturanummer|fakturanr|laskun numero|laskunumero|laskun nro|číslo faktury|számlaszám|számla sorszáma`,
    order: `bestell nr|bestellnr|bestellnummer|ihre bestell nr|ihre bestellnummer|ihre bestellung|nr zamówienia|numer zamówienia|zamówienie nr|vs ordine|vostro ordine|vs ordine n|n ordine|ordine n|ordine nr|numero ordine|rif ordine|sipariş no|sipariş nr|sipariş numarası
      n commande|n de commande|no commande|no de commande|commande n|commande no|numéro de commande|votre commande|votre commande n|pedido|n pedido|nº pedido|no pedido|n de pedido|nº de pedido|número de pedido|su pedido|orden de compra|ordem de compra|nº do pedido
      bestelnr|bestelnummer|uw bestelnummer|uw ordernummer|ert ordernummer|ert ordernr|deres ordrenr|tilausnumero|tilausnro|číslo objednávky|rendelésszám`,
    customer: `kunden nr|kundennr|kundennummer|nr klienta|numer klienta|codice cliente|cod cliente|müşteri no|n client|no client|code client|numéro client|n cliente|nº cliente|código cliente|código de cliente|número de cliente|klantnr|klantnummer|debiteurnummer|kundnr|kundnummer|asiakasnumero`,
    ship: `lieferschein|lieferschein nr|lieferscheinnummer|nr wz|numero ddt|ddt n|irsaliye no|bon de livraison|n bon de livraison|albarán|nº albarán|guia de remessa|pakbon|pakbonnummer|följesedel`,
    'tax-id': `ust idnr|ust id nr|ust id|ustid|steuer nr|steuernummer|nip|p iva|partita iva|cod fisc|codice fiscale|vergi no|vergi numarası|n tva|no tva|tva intracommunautaire|nif|cif|nif cif|btw nr|btw nummer|vat nr|momsnr|momsregnr|y tunnus|alv nro|dič|adószám`
  },
  party: {
    customer: `kunde|käufer|auftraggeber|rechnungsempfänger|rechnungsadresse|rechnung an|nabywca|cliente|spett le|spettabile|acquirente|cessionario|alıcı|müşteri|sayın|facturé à|acheteur|adresse de facturation|facturar a|comprador|dirección de facturación|faturar a|klant|factuuradres|köpare|kund|faktureringsadress|fakturaadresse|asiakas|odběratel|vevő`,
    vendor: `verkäufer|lieferant|rechnungssteller|sprzedawca|wystawca|fornitore|venditore|cedente|satıcı|vendeur|fournisseur|émetteur|vendedor|proveedor|emisor|fornecedor|leverancier|verkoper|säljare|leverantör|leverandør|toimittaja|myyjä|dodavatel|eladó`,
    'ship-to': `lieferadresse|lieferanschrift|lieferung an|warenempfänger|adres dostawy|destinazione|luogo di consegna|indirizzo di consegna|teslimat adresi|sevk adresi|adresse de livraison|livré à|livrer à|dirección de entrega|enviar a|morada de entrega|afleveradres|leveringsadres|leveransadress|leveringsadresse|toimitusosoite`
  },
  money: {
    total: `gesamtbetrag|gesamtsumme|gesamt|endbetrag|endsumme|summe|bruttobetrag|rechnungsbetrag|razem|suma|razem brutto|wartość brutto|totale|totale fattura|totale documento|importo totale|toplam|genel toplam|total ttc|montant total|montant ttc|total factura|importe total|total geral|valor total|total da fatura|totaal|totaalbedrag|totaal incl btw|totalt|totalbelopp|summa|yhteensä|celkem|összesen|végösszeg`,
    due: `zahlbetrag|zu zahlen|zu zahlender betrag|do zapłaty|razem do zapłaty|totale da pagare|netto a pagare|importo da pagare|ödenecek tutar|ödenecek toplam|net à payer|à payer|reste à payer|total a pagar|importe a pagar|te betalen|te betalen bedrag|att betala|at betale|å betale|maksettava|maksettava yhteensä|k úhradě|fizetendő`,
    subtotal: `zwischensumme|nettobetrag|nettosumme|summe netto|warenwert|wartość netto|razem netto|suma netto|imponibile|totale imponibile|ara toplam|mal hizmet toplam tutarı|total ht|montant ht|sous total|base imponible|subtotaal|totaal excl btw|bedrag excl btw|nettobelopp|summa exkl moms|veroton|veroton yhteensä`,
    tax: `mwst|mwst betrag|mehrwertsteuer|ust|umsatzsteuer|kwota vat|podatek vat|iva|totale iva|kdv|hesaplanan kdv|tva|montant tva|total tva|btw|btw bedrag|moms|momsbelopp|mva|alv|alv yhteensä|dph`,
    shipping: `versandkosten|versand|fracht|frachtkosten|lieferkosten|porto|porto und verpackung|koszt dostawy|koszty transportu|transport i pakowanie|spese di spedizione|spese di trasporto|trasporto|nakliye|nakliye bedeli|kargo|frais de port|frais de livraison|port et emballage|gastos de envío|portes|portes de envío|verzendkosten|vrachtkosten|frakt|fraktkostnad|fragt|rahti|toimituskulut`,
    discount: `rabatt|skonto|nachlass|rabat|upust|sconto|iskonto|indirim|remise|rabais|descuento|desconto|korting|alennus`
  },
  cell: {
    quantity: `menge|anzahl|stück|ilość|quantità|q tà|qtà|miktar|adet|quantité|qté|cantidad|cant|quantidade|aantal|antal|määrä|množství|mennyiség`,
    price: `einzelpreis|preis|stückpreis|ep|cena|cena jedn|cena jednostkowa|cena netto|prezzo|prezzo unitario|birim fiyat|birim fiyatı|fiyat|prix|prix unitaire|prix unit|pu ht|precio|precio unitario|precio unit|preço|preço unitário|prijs|stukprijs|prijs per stuk|pris|à pris|enhetspris|stykpris|hinta|yksikköhinta|egységár`,
    amount: `betrag|gesamtpreis|gesamt|wartość|wartość netto|wartość brutto|importo|totale|tutar|toplam|montant|montant ht|importe|valor|bedrag|totaal|belopp|summa|beløb|beløp|yhteensä|összeg`,
    description: `bezeichnung|beschreibung|artikelbezeichnung|leistung|leistungsbeschreibung|nazwa|nazwa towaru|nazwa towaru lub usługi|opis|descrizione|açıklama|mal hizmet|cinsi|désignation|libellé|descripción|concepto|descrição|omschrijving|beskrivning|benämning|beskrivelse|kuvaus|nimike|popis|megnevezés`,
    code: `artikel nr|artikelnr|artikelnummer|art nr|kod|kod towaru|indeks|codice|codice articolo|stok kodu|ürün kodu|référence|réf|código|artikelcode|tuotenumero`,
    tax: `mwst|ust|vat|stawka vat|iva|aliquota|kdv|kdv oranı|tva|btw|moms|alv`
  }
};
