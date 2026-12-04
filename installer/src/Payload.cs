using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Threading;
using System.Threading.Tasks;

namespace Dshsd.Setup
{
    /// <summary>
    /// 安装包自身的载荷容器（由 installer/build.js 生成，格式见 installer/README.md）。
    ///
    /// 为什么不用 zip：Windows 自带的解压组件只认「从头开始的 zip」，把 zip 追加在 exe
    /// 后面会让中央目录里的绝对偏移全部失效；而系统安装框架（MSI/NSIS）要么慢、要么
    /// 需要额外运行时。这里用一个最小的自有容器：头部一张定长表 + 每文件独立的
    /// raw-deflate 流，偏移全部是绝对偏移，因此可以**多线程各自 seek 读取**，
    /// 解压与落盘完全并行，且每个文件的校验互相独立。
    /// </summary>
    internal sealed class PayloadEntry
    {
        public string Path;
        public long DataOffset;
        public long SizeRaw;
        public long SizeStored;
        public uint Crc32;
        public byte Method;
    }

    /// <summary>只读子流：把「载荷里某个文件的压缩数据」限制成一个独立流给解压器。</summary>
    internal sealed class SubStream : Stream
    {
        private readonly Stream _inner;
        private readonly long _start;
        private readonly long _length;
        private long _position;

        public SubStream(Stream inner, long start, long length)
        {
            _inner = inner;
            _start = start;
            _length = length;
            _inner.Position = start;
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return false; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return _length; } }

        public override long Position
        {
            get { return _position; }
            set { throw new NotSupportedException(); }
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            long remaining = _length - _position;
            if (remaining <= 0) return 0;
            int want = (int)Math.Min(count, remaining);
            int read = _inner.Read(buffer, offset, want);
            if (read > 0) _position += read;
            return read;
        }

        public override void Flush()
        {
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            throw new NotSupportedException();
        }

        public override void SetLength(long value)
        {
            throw new NotSupportedException();
        }

        public override void Write(byte[] buffer, int offset, int count)
        {
            throw new NotSupportedException();
        }
    }

    /// <summary>CRC-32（IEEE 802.3），与 Node 侧 zlib.crc32 结果一致。</summary>
    internal sealed class Crc32
    {
        private static readonly uint[] Table = BuildTable();
        private uint _value = 0xFFFFFFFFu;

        private static uint[] BuildTable()
        {
            uint[] table = new uint[256];
            for (uint i = 0; i < 256; i++)
            {
                uint crc = i;
                for (int bit = 0; bit < 8; bit++)
                {
                    crc = (crc & 1u) != 0u ? (0xEDB88320u ^ (crc >> 1)) : (crc >> 1);
                }
                table[i] = crc;
            }
            return table;
        }

        public void Append(byte[] buffer, int offset, int count)
        {
            uint crc = _value;
            for (int i = 0; i < count; i++)
            {
                crc = Table[(crc ^ buffer[offset + i]) & 0xFFu] ^ (crc >> 8);
            }
            _value = crc;
        }

        public uint Value
        {
            get { return _value ^ 0xFFFFFFFFu; }
        }
    }

    internal sealed class PayloadException : Exception
    {
        public PayloadException(string message) : base(message)
        {
        }
    }

    internal sealed class PayloadReader : IDisposable
    {
        private const string PayloadMagic = "DSHSDPAY";
        private const string FooterMagic = "DSHSDEND";
        private const int FooterSize = 32;
        private const int HeaderSize = 64;

        private FileStream _file;

        public readonly List<PayloadEntry> Entries = new List<PayloadEntry>();
        public long TotalRaw;
        public long TotalStored;
        public long PayloadStart;

        private PayloadReader()
        {
        }

        public int FileCount
        {
            get { return Entries.Count; }
        }

        /// <summary>读取并校验当前 exe 尾部追加的载荷表；失败时抛出带原因的异常。</summary>
        public static PayloadReader Open(string exePath)
        {
            PayloadReader reader = new PayloadReader();
            reader._file = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16, FileOptions.SequentialScan);
            try
            {
                reader.ParseFooterAndTable();
                return reader;
            }
            catch
            {
                reader.Dispose();
                throw;
            }
        }

        private void ParseFooterAndTable()
        {
            long length = _file.Length;
            if (length < HeaderSize + FooterSize)
            {
                throw new PayloadException("安装包不完整：文件长度不足以容纳载荷尾部。");
            }

            _file.Position = length - FooterSize;
            byte[] footer = new byte[FooterSize];
            ReadExactly(_file, footer, FooterSize);
            string footerMagic = System.Text.Encoding.ASCII.GetString(footer, 0, 8);
            if (!string.Equals(footerMagic, FooterMagic, StringComparison.Ordinal))
            {
                throw new PayloadException("安装包不完整：找不到载荷尾部标记（可能被截断或被杀毒软件隔离）。");
            }

            PayloadStart = BitConverter.ToInt64(footer, 8);
            long payloadLength = BitConverter.ToInt64(footer, 16);
            if (PayloadStart < 0 || payloadLength <= 0 || PayloadStart + payloadLength > length - FooterSize + 1)
            {
                throw new PayloadException("安装包载荷偏移非法：记录值与本机文件长度不一致。");
            }

            _file.Position = PayloadStart;
            byte[] header = new byte[HeaderSize];
            ReadExactly(_file, header, HeaderSize);
            string magic = System.Text.Encoding.ASCII.GetString(header, 0, 8);
            if (!string.Equals(magic, PayloadMagic, StringComparison.Ordinal))
            {
                throw new PayloadException("安装包载荷头损坏：magic 不匹配。");
            }

            int version = BitConverter.ToInt32(header, 8);
            if (version != 1)
            {
                throw new PayloadException("安装包格式版本不受支持：" + version.ToString());
            }

            int count = BitConverter.ToInt32(header, 12);
            if (count <= 0 || count > 400000)
            {
                throw new PayloadException("安装包文件数异常：" + count.ToString());
            }

            long dataStart = BitConverter.ToInt64(header, 16);
            TotalRaw = BitConverter.ToInt64(header, 24);
            TotalStored = BitConverter.ToInt64(header, 32);
            if (dataStart < HeaderSize || PayloadStart + dataStart > length)
            {
                throw new PayloadException("安装包载荷头损坏：数据区偏移越界。");
            }

            long cursor = PayloadStart + HeaderSize;
            byte[] fixedPart = new byte[34];
            byte[] pathBytes = new byte[1024];
            for (int i = 0; i < count; i += 1)
            {
                _file.Position = cursor;
                ReadExactly(_file, fixedPart, 2);
                int pathLength = BitConverter.ToUInt16(fixedPart, 0);
                if (pathLength == 0 || pathLength > 1024)
                {
                    throw new PayloadException("安装包文件表损坏（路径长度异常）。");
                }
                if (pathBytes.Length < pathLength)
                {
                    pathBytes = new byte[pathLength];
                }
                _file.Position = cursor + 2;
                ReadExactly(_file, pathBytes, pathLength);

                ReadExactly(_file, fixedPart, 32);
                PayloadEntry entry = new PayloadEntry();
                entry.Path = System.Text.Encoding.UTF8.GetString(pathBytes, 0, pathLength).Replace('\\', '/');
                // 表里记的是「相对载荷起点」的偏移：这样载荷可以先于 exe 壳生成，
                // 追加到尾部时不需要回头改任何数字。
                entry.DataOffset = PayloadStart + BitConverter.ToInt64(fixedPart, 0);
                entry.SizeRaw = BitConverter.ToInt64(fixedPart, 8);
                entry.SizeStored = BitConverter.ToInt64(fixedPart, 16);
                entry.Crc32 = BitConverter.ToUInt32(fixedPart, 24);
                entry.Method = fixedPart[28];
                Entries.Add(entry);

                cursor += 2 + pathLength + 32;
            }

            // 表的末尾不能越过数据区起点（两边都是绝对偏移）
            if (cursor > PayloadStart + dataStart)
            {
                throw new PayloadException("安装包文件表越界：表长度与数据起始偏移不匹配。");
            }
        }

        private static void ReadExactly(Stream stream, byte[] buffer, int count)
        {
            int read = 0;
            while (read < count)
            {
                int got = stream.Read(buffer, read, count - read);
                if (got <= 0)
                {
                    throw new PayloadException("安装包读取中断：文件比记录的短。");
                }
                read += got;
            }
        }

        /// <summary>
        /// 并行解压到目标目录。
        /// </summary>
        /// <param name="targetDir">安装目录（必须已存在或可创建）。</param>
        /// <param name="onFileDone">每完成一个文件回调一次（已处理文件数、已处理原始字节数、当前文件路径）。</param>
        /// <param name="token">取消令牌。</param>
        public void ExtractAll(string targetDir, Action<int, long, string> onFileDone, CancellationToken token)
        {
            // 先单线程把目录树建好：否则多线程各自 CreateDirectory 会互相抢锁
            HashSet<string> dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (PayloadEntry entry in Entries)
            {
                string full = CombineSafe(targetDir, entry.Path);
                string dir = System.IO.Path.GetDirectoryName(full);
                if (dir != null && dirs.Add(dir))
                {
                    Directory.CreateDirectory(dir);
                }
            }
            Directory.CreateDirectory(targetDir);

            int processed = 0;
            long bytes = 0;
            int index = -1;
            ConcurrentQueue<string> failures = new ConcurrentQueue<string>();

            int threads = Math.Max(2, Math.Min(Environment.ProcessorCount, 8));
            ParallelOptions options = new ParallelOptions();
            options.MaxDegreeOfParallelism = threads;
            options.CancellationToken = token;

            Parallel.For(0, threads, options, worker =>
            {
                FileStream stream = new FileStream(_file.Name, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 17, FileOptions.SequentialScan);
                byte[] buffer = new byte[1 << 17];
                try
                {
                    while (!token.IsCancellationRequested)
                    {
                        int current = Interlocked.Increment(ref index);
                        if (current >= Entries.Count) break;
                        PayloadEntry entry = Entries[current];

                        if (entry.Method == 0xFF)
                        {
                            // 目录占位项：目录树已在上一步建好
                            continue;
                        }

                        string full = CombineSafe(targetDir, entry.Path);
                        try
                        {
                            long raw = ExtractOne(stream, entry, full, buffer);
                            Interlocked.Add(ref bytes, raw);
                            int done = Interlocked.Increment(ref processed);
                            if (onFileDone != null) onFileDone(done, Interlocked.Read(ref bytes), entry.Path);
                        }
                        catch (Exception error)
                        {
                            failures.Enqueue(entry.Path + " -> " + error.Message);
                            throw;
                        }
                    }
                }
                finally
                {
                    stream.Dispose();
                }
            });

            if (failures.Count > 0)
            {
                string first;
                failures.TryPeek(out first);
                throw new PayloadException("写入文件失败（" + failures.Count.ToString() + " 项）：" + first);
            }
        }

        private static long ExtractOne(FileStream source, PayloadEntry entry, string full, byte[] buffer)
        {
            using (SubStream sub = new SubStream(source, entry.DataOffset, entry.SizeStored))
            using (Stream produced = entry.Method == 1 ? (Stream)new DeflateStream(sub, CompressionMode.Decompress) : sub)
            using (FileStream output = new FileStream(full, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16, FileOptions.SequentialScan))
            {
                Crc32 crc = new Crc32();
                long total = 0;
                while (true)
                {
                    int read = produced.Read(buffer, 0, buffer.Length);
                    if (read <= 0) break;
                    crc.Append(buffer, 0, read);
                    output.Write(buffer, 0, read);
                    total += read;
                }
                output.Flush(true);

                if (total != entry.SizeRaw)
                {
                    throw new PayloadException("解压长度不符（期望 " + entry.SizeRaw.ToString() + "，实得 " + total.ToString() + "）。");
                }
                if (crc.Value != entry.Crc32)
                {
                    throw new PayloadException("校验和不符（文件可能已损坏）。");
                }
                return total;
            }
        }

        /// <summary>把容器里的相对路径安全地拼到目标目录下，拒绝任何越界路径。</summary>
        public static string CombineSafe(string root, string relative)
        {
            string cleaned = relative.Replace('/', System.IO.Path.DirectorySeparatorChar);
            string full = System.IO.Path.GetFullPath(System.IO.Path.Combine(root, cleaned));
            string rootFull = System.IO.Path.GetFullPath(root);
            if (!rootFull.EndsWith(System.IO.Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal))
            {
                rootFull += System.IO.Path.DirectorySeparatorChar;
            }
            if (!full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
            {
                throw new PayloadException("载荷内的路径越界，已拒绝安装：" + relative);
            }
            return full;
        }

        public void Dispose()
        {
            if (_file != null)
            {
                _file.Dispose();
                _file = null;
            }
        }
    }
}
