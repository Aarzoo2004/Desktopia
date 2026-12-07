using System.IO.Compression;
using System.Text;
using System.Text.Json;
using DiskScan.Core.Content;
using UglyToad.PdfPig.Writer;

namespace DiskScan.Tests;

public sealed class ContentExtractTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "diskscan-content-" + Guid.NewGuid().ToString("N"));
    public ContentExtractTests() => Directory.CreateDirectory(_dir);
    public void Dispose() { if (Directory.Exists(_dir)) Directory.Delete(_dir, recursive: true); }

    private string P(string name) => Path.Combine(_dir, name);

    private static void Zip(string path, params (string Entry, string Xml)[] entries)
    {
        using var fs = new FileStream(path, FileMode.Create);
        using var zip = new ZipArchive(fs, ZipArchiveMode.Create);
        foreach (var (entry, xml) in entries)
        {
            var e = zip.CreateEntry(entry);
            using var w = new StreamWriter(e.Open(), new UTF8Encoding(false));
            w.Write(xml);
        }
    }

    private string Docx(string name, params string[] paragraphs)
    {
        var body = string.Concat(paragraphs.Select(p => $"<w:p><w:r><w:t>{p}</w:t></w:r></w:p>"));
        Zip(P(name), ("word/document.xml", $"<?xml version=\"1.0\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}</w:body></w:document>"));
        return P(name);
    }

    [Fact]
    public void Docx_text_is_extracted_with_paragraphs_separated()
    {
        var f = Docx("a.docx", "Rental agreement", "for the flat on Main Street");
        var (text, words, error) = TextExtractor.Extract(f, "docx", 1500);
        Assert.Null(error);
        Assert.Equal("Rental agreement for the flat on Main Street", text);
        Assert.Equal(8, words);
    }

    [Fact]
    public void Xlsx_shared_strings_are_extracted()
    {
        Zip(P("b.xlsx"), ("xl/sharedStrings.xml", "<sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><si><t>Invoice</t></si><si><t>March totals</t></si></sst>"));
        var (text, _, error) = TextExtractor.Extract(P("b.xlsx"), "xlsx", 1500);
        Assert.Null(error);
        Assert.Equal("Invoice March totals", text);
    }

    [Fact]
    public void Pptx_slides_are_read_in_number_order()
    {
        string Slide(string t) => $"<p:sld xmlns:p=\"p\" xmlns:a=\"a\"><a:p><a:r><a:t>{t}</a:t></a:r></a:p></p:sld>";
        Zip(P("c.pptx"), ("ppt/slides/slide10.xml", Slide("tenth")), ("ppt/slides/slide2.xml", Slide("second")), ("ppt/slides/slide1.xml", Slide("first")));
        var (text, _, error) = TextExtractor.Extract(P("c.pptx"), "pptx", 1500);
        Assert.Null(error);
        Assert.Equal("first second tenth", text);
    }

    [Fact]
    public void Pdf_text_is_extracted()
    {
        var builder = new PdfDocumentBuilder();
        var font = builder.AddStandard14Font(UglyToad.PdfPig.Fonts.Standard14Fonts.Standard14Font.Helvetica);
        var page = builder.AddPage(595, 842);
        page.AddText("Quarterly tax statement", 12, new UglyToad.PdfPig.Core.PdfPoint(50, 700), font);
        System.IO.File.WriteAllBytes(P("d.pdf"), builder.Build());

        var (text, _, error) = TextExtractor.Extract(P("d.pdf"), "pdf", 1500);
        Assert.Null(error);
        Assert.Contains("Quarterly tax statement", text);
    }

    [Fact]
    public void Plain_text_files_are_read_and_the_word_limit_is_applied()
    {
        System.IO.File.WriteAllText(P("e.txt"), string.Join(" ", Enumerable.Range(1, 5000).Select(i => "w" + i)));
        var (text, words, _) = TextExtractor.Extract(P("e.txt"), "txt", 100);
        Assert.Equal(100, words);
        Assert.StartsWith("w1 w2 w3", text);
        Assert.EndsWith("w100", text);
    }

    [Fact]
    public void Control_characters_and_extra_whitespace_are_cleaned()
    {
        System.IO.File.WriteAllText(P("f.txt"), "one\u0000two \r\n\t three   four");
        var (text, _, _) = TextExtractor.Extract(P("f.txt"), "txt", 100);
        Assert.Equal("onetwo three four", text);
    }

    [Fact]
    public void A_damaged_docx_is_an_error_not_a_crash()
    {
        System.IO.File.WriteAllText(P("bad.docx"), "this is not a zip file");
        var (text, _, error) = TextExtractor.Extract(P("bad.docx"), "docx", 1500);
        Assert.Null(text);
        Assert.False(string.IsNullOrEmpty(error));
    }

    [Fact]
    public void A_damaged_pdf_is_an_error_not_a_crash()
    {
        System.IO.File.WriteAllText(P("bad.pdf"), "%PDF-1.4 garbage garbage");
        var (text, _, error) = TextExtractor.Extract(P("bad.pdf"), "pdf", 1500);
        Assert.Null(text);
        Assert.False(string.IsNullOrEmpty(error));
    }

    [Fact]
    public void Xml_with_an_external_entity_is_refused()
    {
        Zip(P("x.docx"), ("word/document.xml", "<?xml version=\"1.0\"?><!DOCTYPE d [<!ENTITY x SYSTEM \"file:///C:/Windows/win.ini\">]><d><t>&x;</t></d>"));
        var (text, _, error) = TextExtractor.Extract(P("x.docx"), "docx", 1500);
        Assert.Null(text);
        Assert.NotNull(error);
    }

    [Fact]
    public void Extraction_never_changes_the_file()
    {
        var f = Docx("keep.docx", "hello world");
        var before = System.IO.File.ReadAllBytes(f);
        var stamp = System.IO.File.GetLastWriteTimeUtc(f);
        TextExtractor.Extract(f, "docx", 100);
        Assert.Equal(before, System.IO.File.ReadAllBytes(f));
        Assert.Equal(stamp, System.IO.File.GetLastWriteTimeUtc(f));
    }

    [Fact]
    public void A_file_open_for_writing_elsewhere_can_still_be_read()
    {
        var f = P("open.txt");
        using var writer = new FileStream(f, FileMode.Create, FileAccess.Write, FileShare.ReadWrite);
        writer.Write(Encoding.UTF8.GetBytes("still readable"));
        writer.Flush();
        var (text, _, error) = TextExtractor.Extract(f, "txt", 100);
        Assert.Null(error);
        Assert.Equal("still readable", text);
    }

    // ------------------------------------------------------------------------------ the folder runner

    private static List<JsonElement> Rows(string path) =>
        System.IO.File.ReadAllLines(path).Select(l => JsonDocument.Parse(l).RootElement.Clone()).ToList();

    [Fact]
    public void Runner_lists_documents_with_statuses_and_ignores_everything_else()
    {
        Directory.CreateDirectory(P("sub"));
        Docx("sub\\rent.docx", "rental agreement");
        System.IO.File.WriteAllText(P("notes.txt"), "plain notes here");
        System.IO.File.WriteAllText(P("empty.txt"), "   ");
        System.IO.File.WriteAllText(P("old.doc"), "legacy");
        System.IO.File.WriteAllText(P("bad.docx"), "not a zip");
        System.IO.File.WriteAllText(P("~$lock.docx"), "office lock file");
        System.IO.File.WriteAllText(P("photo.jpg"), "not a document");
        System.IO.File.WriteAllText(P("run.exe"), "program");

        var s = ContentExtractRunner.Run(new ContentExtractOptions(_dir, P("out.ndjson")));
        var rows = Rows(P("out.ndjson")).ToDictionary(r => r.GetProperty("name").GetString()!);

        Assert.Equal(5, s.Listed);
        Assert.Equal(2, s.Ready);
        Assert.Equal(2, s.Skipped);
        Assert.Equal(1, s.Failed);
        Assert.Equal("pending", rows["rent.docx"].GetProperty("status").GetString());
        Assert.Equal("rental agreement", rows["rent.docx"].GetProperty("text").GetString());
        Assert.Equal(2, rows["rent.docx"].GetProperty("words").GetInt32());
        Assert.Equal("skipped", rows["empty.txt"].GetProperty("status").GetString());
        Assert.Equal("skipped", rows["old.doc"].GetProperty("status").GetString());
        Assert.Equal("failed", rows["bad.docx"].GetProperty("status").GetString());
        Assert.False(rows.ContainsKey("~$lock.docx"));
        Assert.False(rows.ContainsKey("photo.jpg"));
        Assert.False(rows.ContainsKey("run.exe"));
        Assert.Equal(P("sub\\rent.docx"), rows["rent.docx"].GetProperty("path").GetString());
        Assert.Equal(Path.GetFullPath(_dir).TrimEnd('\\'), rows["rent.docx"].GetProperty("folder").GetString());
        Assert.Equal("docx", rows["rent.docx"].GetProperty("ext").GetString());
    }

    [Fact]
    public void Runner_skips_files_over_the_size_limit_without_reading_them()
    {
        System.IO.File.WriteAllBytes(P("big.txt"), new byte[2 * 1024 * 1024]);
        var s = ContentExtractRunner.Run(new ContentExtractOptions(_dir, P("out.ndjson"), MaxFileMb: 1));
        var row = Rows(P("out.ndjson")).Single();
        Assert.Equal("skipped", row.GetProperty("status").GetString());
        Assert.Contains("larger than 1 MB", row.GetProperty("error").GetString());
        Assert.Equal(1, s.Skipped);
    }

    [Fact]
    public void Runner_replaces_an_existing_output_file_and_leaves_no_temp_file()
    {
        System.IO.File.WriteAllText(P("a.txt"), "first run");
        ContentExtractRunner.Run(new ContentExtractOptions(_dir, P("out.ndjson")));
        System.IO.File.WriteAllText(P("a.txt"), "second run");
        ContentExtractRunner.Run(new ContentExtractOptions(_dir, P("out.ndjson")));
        Assert.Equal("second run", Rows(P("out.ndjson")).Single().GetProperty("text").GetString());
        Assert.False(System.IO.File.Exists(P("out.ndjson.tmp")));
    }

    [Fact]
    public void Runner_refuses_a_missing_folder()
    {
        Assert.Throws<DirectoryNotFoundException>(() => ContentExtractRunner.Run(new ContentExtractOptions(P("nope"), P("out.ndjson"))));
    }

    [Fact]
    public void Runner_does_not_modify_any_scanned_file()
    {
        var f = Docx("safe.docx", "do not touch");
        var before = System.IO.File.ReadAllBytes(f);
        var stamp = System.IO.File.GetLastWriteTimeUtc(f);
        ContentExtractRunner.Run(new ContentExtractOptions(_dir, P("out.ndjson")));
        Assert.Equal(before, System.IO.File.ReadAllBytes(f));
        Assert.Equal(stamp, System.IO.File.GetLastWriteTimeUtc(f));
    }
}
