import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from PIL import Image,ImageDraw

spec=importlib.util.spec_from_file_location("worker",Path(__file__).with_name("phoenix-local-expert-pdf.py"))
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

def scanned_fixture(path,pages=2):
    images=[]
    for i in range(pages):
        img=Image.new("RGB",(480,640),"white")
        draw=ImageDraw.Draw(img)
        draw.rectangle((20,20,200,75),fill="black")
        draw.text((25,100),f"Synthetic report {i+1} / no patient",fill="black")
        images.append(img)
    images[0].save(path,"PDF",save_all=True,append_images=images[1:])

def text_fixture(path):
    stream=b"BT /F1 12 Tf 40 700 Td (Synthetic sodium 140 mmol/L) Tj ET"
    objects=[b"<< /Type /Catalog /Pages 2 0 R >>",b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",b"<< /Length "+str(len(stream)).encode()+b" >>\nstream\n"+stream+b"\nendstream"]
    out=bytearray(b"%PDF-1.4\n")
    offsets=[]
    for i,body in enumerate(objects,1):
        offsets.append(len(out));out.extend(f"{i} 0 obj\n".encode()+body+b"\nendobj\n")
    start=len(out)
    out.extend(f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode())
    for off in offsets: out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n".encode())
    path.write_bytes(out)

class PdfContractTests(unittest.TestCase):
    def test_text_and_raster_page_are_both_preserved(self):
        with TemporaryDirectory() as d:
            job=Path(d); source=job/"report.pdf";text_fixture(source)
            receipt=worker.convert_pdf(source,job)
            self.assertEqual(receipt["pages"],1)
            self.assertIn("Synthetic sodium 140 mmol/L",(job/"text.txt").read_text(encoding="utf-8"))
            with Image.open(job/"page-1.png") as image: self.assertEqual(image.size,(1530,1980))
    def test_scanned_pdf_renders_every_page_even_without_text(self):
        with TemporaryDirectory() as d:
            job=Path(d); source=job/"report.pdf";scanned_fixture(source)
            receipt=worker.convert_pdf(source,job)
            self.assertEqual(receipt["pages"],2)
            self.assertEqual(len(receipt["images"]),2)
            for i in range(1,3):
                self.assertTrue((job/f"page-{i}.png").is_file())
                with Image.open(job/f"page-{i}.png") as image: self.assertEqual(image.mode,"RGB")
    def test_reject_over_budget_without_partial_page_output(self):
        with TemporaryDirectory() as d:
            job=Path(d); source=job/"report.pdf";scanned_fixture(source,5)
            with self.assertRaises(ValueError): worker.convert_pdf(source,job)
            self.assertFalse((job/"page-1.png").exists())


    def test_lossless_webp_conversion_preserves_each_pixel_and_dimensions(self):
        with TemporaryDirectory() as d:
            job=Path(d); source=job/"image.webp"
            image=Image.new("RGB",(13,7))
            image.putdata([(i*3%256,i*7%256,i*11%256) for i in range(91)])
            image.save(source,"WEBP",lossless=True)
            receipt=worker.convert_webp(source,job)
            with Image.open(source) as original, Image.open(job/"image.png") as converted:
                self.assertEqual(converted.size,original.size)
                self.assertEqual(converted.tobytes(),original.tobytes())
            self.assertEqual((receipt["width"],receipt["height"]),(13,7))

    def test_non_webp_is_rejected_without_derivative(self):
        with TemporaryDirectory() as d:
            job=Path(d); source=job/"image.webp"
            Image.new("RGB",(10,10)).save(source,"PNG")
            with self.assertRaises(ValueError):worker.convert_webp(source,job)
            self.assertFalse((job/"image.png").exists())
if __name__=="__main__":unittest.main()