using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows;
using VietLensDesktop.Engine;

namespace VietLensDesktop;

public partial class App : System.Windows.Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        if (e.Args.Contains("--self-test"))
        {
            RunSelfTestAndExit();
            return;
        }

        base.OnStartup(e);
        var main = new MainWindow();
        MainWindow = main;
        main.Show();
    }

    private void RunSelfTestAndExit()
    {
        var log = new StringBuilder();
        try
        {
            var swLoad = Stopwatch.StartNew();
            using var ocr = new OcrService();
            ocr.Initialize();
            var vp = new VietPhraseEngine();
            vp.LoadFromDirectory(Path.Combine(AppContext.BaseDirectory, "dict"));
            swLoad.Stop();

            log.AppendLine($"OCR={ocr.ModelStatusText}");
            log.AppendLine($"VP={vp.VietPhraseCount}, Names={vp.NamesCount}, HV={vp.HanVietCount}, LuatNhan={vp.LuatNhanCount}, LoadMs={swLoad.ElapsedMilliseconds}");

            // Render a synthetic Chinese game dialogue box to test full OCR -> VietPhrase pipeline
            using var bmp = new Bitmap(760, 220);
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.FromArgb(20, 24, 38));
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                using var font = new Font("Microsoft YaHei", 22, System.Drawing.FontStyle.Bold);
                using var brush = new SolidBrush(Color.White);
                g.DrawString("区区魔教宵小，也敢在此阻我剑路？", font, brush, new PointF(28, 36));
                g.DrawString("HP: 1200  技能冷却中，请稍候再试。", font, brush, new PointF(28, 110));
            }

            var swOcr = Stopwatch.StartNew();
            var blocks = ocr.RecognizeBitmap(bmp);
            swOcr.Stop();

            var swTrans = Stopwatch.StartNew();
            foreach (var b in blocks)
            {
                b.TranslatedText = vp.Translate(b.SourceText);
            }
            swTrans.Stop();

            log.AppendLine($"DetectedBlocks={blocks.Count}, OcrMs={swOcr.ElapsedMilliseconds}, TranslateMs={swTrans.ElapsedMilliseconds}");
            foreach (var b in blocks)
            {
                log.AppendLine($"SRC: {b.SourceText}");
                log.AppendLine($"VI : {b.TranslatedText}");
            }

            File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "self-test-result.txt"), log.ToString(), Encoding.UTF8);
            Shutdown(0);
        }
        catch (Exception ex)
        {
            log.AppendLine($"ERROR: {ex}");
            File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "self-test-result.txt"), log.ToString(), Encoding.UTF8);
            Shutdown(1);
        }
    }
}
