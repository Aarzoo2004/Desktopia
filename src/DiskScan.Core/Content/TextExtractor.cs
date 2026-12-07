using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using UglyToad.PdfPig;

namespace DiskScan.Core.Content;

/// <summary>
/// Pulls the first words of plain text out of one document. Strictly read-only: the file is opened for reading
/// (sharing allowed) and never changed. No AI is involved. Anything unreadable becomes an error message, never a guess.
/// </summary>
public static class TextExtractor
{
    public static readonly string[] SupportedExtensions = { "pdf", "docx", "xlsx", "pptx", "txt", "md", "csv" };
    public static readonly string[] LegacyExtensions = { "doc", "xls", "ppt", "rtf", "odt" };   // listed as "skipped", not read

    private const long MaxEntryBytes = 30L * 1024 * 1024;     // cap on how much XML is read from one zip entry (zip-bomb guard)
    private const int MaxTextFileChars = 400_000;             // plain-text files: only the beginning is ever read

    public static bool IsSupported(string ext) => Array.IndexOf(SupportedExtensions, ext) >= 0;
    public static bool IsLegacy(string ext) => Array.IndexOf(LegacyExtensions, ext) >= 0;

    /// <summary>Returns the first <paramref name="maxWords"/> words (single spaces), or an error. Never both.</summary>
    public static (string? Text, int Words, string? Error) Extract(string path, string ext, int maxWords)
    {
        try
        {
            IEnumerable<string> chunks = ext switch
            {
                "pdf" => PdfChunks(path),
                "docx" => OoxmlChunks(path, e => e.FullName == "word/document.xml"),
                "xlsx" => OoxmlChunks(path, e => e.FullName == "xl/sharedStrings.xml"),
                "pptx" => OoxmlChunks(path, e => e.FullName.StartsWith("ppt/slides/slide", StringComparison.Ordinal) && e.FullName.EndsWith(".xml", StringComparison.Ordinal), orderByNumber: true),
                "txt" or "md" or "csv" => TextChunks(path),
                _ => throw new NotSupportedException($"Unsupported file type: {ext}")
            };
            var (text, words) = TakeWords(chunks, maxWords);
            return (text, words, null);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return (null, 0, Describe(ex));
        }
    }

    private static string Describe(Exception ex) => ex switch
    {
        InvalidDataException => "The file is damaged or not the format its name says.",
        IOException io when io.Message.Contains("being used by another process", StringComparison.OrdinalIgnoreCase) => "The file is open in another program and could not be read.",
        UnauthorizedAccessException => "Access denied.",
        NotSupportedException ns => ns.Message,
        _ when ex.GetType().Name.Contains("Pdf", StringComparison.OrdinalIgnoreCase) || ex.Source?.Contains("PdfPig", StringComparison.OrdinalIgnoreCase) == true
            => "The PDF could not be read (damaged, password protected, or an unusual format).",
        _ => ex.GetType().Name + ": " + ex.Message
    };

    /// <summary>Joins chunks of text into at most maxWords words, stopping reading as soon as there are enough.</summary>
    internal static (string Text, int Words) TakeWords(IEnumerable<string> chunks, int maxWords)
    {
        var sb = new StringBuilder();
        int words = 0;
        foreach (var chunk in chunks)
        {
            foreach (var word in Regex.Split(chunk, @"\s+"))
            {
                if (word.Length == 0) continue;
                var clean = StripControl(word);
                if (clean.Length == 0) continue;
                if (sb.Length > 0) sb.Append(' ');
                sb.Append(clean);
                if (++words >= maxWords) return (sb.ToString(), words);
            }
        }
        return (sb.ToString(), words);
    }

    private static string StripControl(string s)
    {
        foreach (var c in s) if (char.IsControl(c) || c == '�') return new string(s.Where(ch => !char.IsControl(ch) && ch != '�').ToArray());
        return s;
    }

    private static FileStream OpenRead(string path) =>
        new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

    private static IEnumerable<string> TextChunks(string path)
    {
        using var stream = OpenRead(path);
        using var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
        var buffer = new char[8192];
        int total = 0, n;
        while (total < MaxTextFileChars && (n = reader.Read(buffer, 0, buffer.Length)) > 0)
        {
            total += n;
            yield return new string(buffer, 0, n);
        }
    }

    private static IEnumerable<string> PdfChunks(string path)
    {
        using var stream = OpenRead(path);
        using var pdf = PdfDocument.Open(stream, new ParsingOptions { UseLenientParsing = true, SkipMissingFonts = true });
        foreach (var page in pdf.GetPages())
            yield return page.Text;
    }

    /// <summary>Text elements (&lt;t&gt;) of the wanted zip entries; paragraph ends become spaces.</summary>
    private static IEnumerable<string> OoxmlChunks(string path, Func<ZipArchiveEntry, bool> wanted, bool orderByNumber = false)
    {
        using var stream = OpenRead(path);
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read);
        var entries = zip.Entries.Where(wanted);
        entries = orderByNumber
            ? entries.OrderBy(e => SlideNumber(e.FullName)).ThenBy(e => e.FullName, StringComparer.Ordinal)
            : entries.OrderBy(e => e.FullName, StringComparer.Ordinal);

        foreach (var entry in entries)
        {
            using var limited = new LimitedStream(entry.Open(), MaxEntryBytes);
            var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, IgnoreComments = true };
            using var xml = XmlReader.Create(limited, settings);
            while (xml.Read())
            {
                if (xml.NodeType == XmlNodeType.Element && xml.LocalName == "t" && !xml.IsEmptyElement)
                    yield return xml.ReadElementContentAsString() + " ";
                else if (xml.NodeType == XmlNodeType.EndElement && (xml.LocalName == "p" || xml.LocalName == "si"))
                    yield return " ";
            }
        }
    }

    private static int SlideNumber(string name)
    {
        var m = Regex.Match(name, @"slide(\d+)\.xml$");
        return m.Success && int.TryParse(m.Groups[1].Value, out var n) ? n : int.MaxValue;
    }

    /// <summary>Stops reading after a fixed number of bytes (a damaged or hostile zip entry cannot fill memory).</summary>
    private sealed class LimitedStream : Stream
    {
        private readonly Stream _inner; private long _left;
        public LimitedStream(Stream inner, long limit) { _inner = inner; _left = limit; }
        public override int Read(byte[] buffer, int offset, int count)
        {
            if (_left <= 0) return 0;
            int n = _inner.Read(buffer, offset, (int)Math.Min(count, _left));
            _left -= n;
            return n;
        }
        public override bool CanRead => true; public override bool CanSeek => false; public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        protected override void Dispose(bool disposing) { if (disposing) _inner.Dispose(); base.Dispose(disposing); }
    }
}
