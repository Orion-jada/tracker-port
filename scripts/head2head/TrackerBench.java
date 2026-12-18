package org.opensourcephysics.cabrillo.tracker;

import java.io.*;
import java.util.*;
import javax.swing.SwingUtilities;
import org.opensourcephysics.media.core.*;
import org.opensourcephysics.media.xuggle.XuggleVideo;

// Exercise the installed classes in an isolated JVM. No edits to Tracker's files.
public final class TrackerBench {
    static long start = System.nanoTime();
    static double ms() { return (System.nanoTime()-start)/1e6; }
    static TFrame frame;
    static TrackerPanel panel;
    static XuggleVideo video;
    static void open(String path) throws Exception {
        VideoIO.loadIncrementally=false;
        var ctor=XuggleVideo.class.getDeclaredConstructor(String.class,org.opensourcephysics.controls.XMLControl.class);
        ctor.setAccessible(true);
        video=ctor.newInstance(path,null);
        System.err.printf("Opened %d frames at %.1fms%n",video.getFrameCount(),ms());
    }
    static void attach() {
        frame=new TFrame();
        panel=frame.getCleanTrackerPanel();
        frame.addTab(panel,2,()->{});
        panel.setVideo(video);
        System.err.printf("Panel %s, frame=%d%n",panel,panel.getFrameNumber());
    }
    static void track(String[] args) throws Exception {
        int n= Math.min(video.getFrameCount(), Integer.parseInt(args[2]));
        if(n!=video.getFrameCount() || n!=Integer.parseInt(args[2])) throw new IllegalStateException("frame count");
        panel.setAutoRefresh(false);
        PointMass mass=new PointMass();
        Tracker.warnSkippedStep=false;
        AutoTracker.stopPolicy=args.length>=7 ? 2 : 0;
        mass.setName("Marker");
        panel.addTrack(mass);
        panel.setSelectedTrack(mass);
        AutoTracker a=panel.getAutoTracker(true);
        a.setTrack(mass);
        double x=Double.parseDouble(args[3]), y=Double.parseDouble(args[4]);
        if(args.length>5) {
            var size=AutoTracker.class.getDeclaredField("defaultMaskSize");
            size.setAccessible(true);
            Arrays.fill((int[])size.get(null),Integer.parseInt(args[5]));
        }
        TPoint seed=mass.createStep(0,x,y).getPoints()[0];
        if(!a.addKeyFrame(seed,x,y)) throw new IllegalStateException("seed");
        var wizard=a.getWizard();
        var fast=wizard.getClass().getDeclaredField("fastCheckbox");
        fast.setAccessible(true);
        ((javax.swing.JCheckBox)fast.get(wizard)).setSelected(true);
        panel.setAutoRefresh(false);
        frame.holdPainting(true);
        System.err.println("Mask "+a.getCurrentFrameData().getKeyFrameData().getMask().getBounds2D());
        System.err.printf("Seed %s search %s video=%b%n",seed,a.getSearchRect(),panel.getVideo()==video);
        try (PrintWriter out=new PrintWriter(args[1])) {
            out.println("frame,x,y,score,accepted,ms");
            out.printf("0,%s,%s,,true,0%n",x,y);
            double begin=ms();
            for(int i=1;i<n;i++){
                double before=ms();
                video.setFrameNumber(i);
                if(video.getFrameNumber()!=i || panel.getFrameNumber()!=i) throw new IllegalStateException("Frame requested "+i+" got "+video.getFrameNumber()+" panel "+panel.getFrameNumber());
                if(i==20 || i==60 || i==150) System.err.printf("Step %d search %s%n",i,a.getSearchRect());
                a.markCurrentFrame(true);
                var d=a.getCurrentFrameData();
                double[] wh=d.getMatchWidthAndHeight();
                var step=mass.getStep(i);
                TPoint p=step==null ? null : step.getPoints()[0];
                double dt=ms()-before;
                out.printf("%d,%s,%s,%s,%s,%.4f%n",i,p==null?"":p.x,p==null?"":p.y,wh==null?"":wh[1],p!=null,dt);
                if(i%20==0)out.flush();
                if(p==null && args.length<7)break;
            }
            System.err.printf("Tracking %.1fms total %.1fms%n",ms()-begin,ms());
        }
    }
    public static void main(String[] args) throws Exception {
        Locale.setDefault(Locale.ROOT);
        try {
            SwingUtilities.invokeAndWait(()->{
                try {
                    open(args[0]);
                    if(args[2].equals("times")) {
                        try(PrintWriter out=new PrintWriter(args[1])) {
                            for(int i=0;i<video.getFrameCount();i++) out.println(video.getFrameTime(i));
                        }
                    } else {
                        attach();
                        track(args);
                    }
                }
                catch(Exception e){throw new RuntimeException(e);}
            });
            System.exit(0);
        }catch(Throwable e){e.printStackTrace(); System.exit(1);}
    }
}
